import { GameObject, gridKey, inBounds, SIDE_OFFSETS, type TileCoord } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArcDirector, Border, LandPlan, parseArcText, Registry, showNamingText, type ArcResult, type Dial, type LandLot, type LandSurveyOptions, type Made, type StepArg } from 'arc-director';
import { range, round, uniq } from 'arc-director/utils';
import { Bodiless, Named } from '../engine/components';
import { heldMesh } from '../characters/HeldProps';
import { forgetMadeDefs, ITEM_DEFS } from '../items/defs';
import { Container, Item } from '../items/item-components';
import { DemoWorld } from '../engine/demo-world';
import { decodeGlyphChunk } from '../world/decode-glyph-chunk';
import type { GameHost } from './adapter';
import { syncFurniture } from '../kit/furniture/furniture';
import { sceneBuildings } from '../kit/houses/buildings';
import { Interior } from '../kit/houses/interior';
import { DemoWorldbuilding } from './DemoWorldbuilding';
import { gameWorld } from './game-world';
import { findObject } from './names';
import { lookWorld } from './perception';
import { PlayerInput } from '../characters/PlayerInput';
import { drawMap } from './map-view';
import { tileFill } from '../world/tile-fill';
import { DEMO_LAND, LAND_KINDS, LAND_LINES, PAVING } from './land-kinds';
import { planOutskirts } from '../kit/land/land';
import { spawnRoom } from '../world/spawn';
import { GRASS_Y, TERRAIN } from '../world/terrain-kinds';

/** A meadow chunk: a wall along its north edge, a river across row 8. */
function meadow():{ world:DemoWorld; host:GameHost; craft:DemoWorldbuilding } {
	const world = new DemoWorld();
	const rows = range(16).map((z) => (z === 0 ? '#' : z === 8 ? '~' : '.').repeat(16));
	const legend = { '#': { def: 'wall' as const, height: 1 }, '.': { def: 'grass' as const, height: 0 }, '~': { def: 'water' as const, height: 0 } };
	world.terrain.register(decodeGlyphChunk({ id: 'meadow', origin: { cx: 0, cz: 0 }, legend, tiles: rows }).chunk);
	const host = { world, hooks: {} } as unknown as GameHost;
	return { world, host, craft: new DemoWorldbuilding(host, ['apple']) };
}

const EAST = [1, 0];

/** A gamemaster over `craft` in `host`'s world, looking from `vantage`, with the land plan with `land`: what it enacts of Arc text. */
function gamemaster(host:GameHost, craft:DemoWorldbuilding, vantage?:string, land?:LandSurveyOptions) {
	const director = new ArcDirector<GameObject>().withVerbs((v) => v.addStock().addStockGamemaster()).withWorld(gameWorld(host)).withWorldbuilding(craft, land && { land }).withDials().withItemBehaviors({}, craft).addGamemaster('Gamemaster', vantage ? { vantage } : {});
	return { director, run: (text:string):Promise<ArcResult> => director.gamemaster('Gamemaster')!.enact(parseArcText(text, director.verbs)) };
}

/** A thing called `id` standing at `x`, `z` of `world`, to put things by. */
function addNamed(world:DemoWorld, id:string, x:number, z:number):void {
	const go = new GameObject(id, id);
	go.addComponent(Named, { id });
	go.transform.localPosition = { x, y: 0, z };
	world.add(go);
}

/** Every tile of `area`, row by row. */
function tilesIn({ min, max }:{ min:readonly number[]; max:readonly number[] }):TileCoord[] {
	const tiles:TileCoord[] = [];
	for (let tz = Math.floor(min[1]!); tz <= max[1]!; tz++) {
		for (let tx = Math.floor(min[0]!); tx <= max[0]!; tx++) {
			tiles.push({ tx, tz });
		}
	}
	return tiles;
}

/** The four tiles beside `at`. */
const sidesOf = (at:TileCoord):TileCoord[] => Object.values(SIDE_OFFSETS).map(({ tx, tz }) => ({ tx: at.tx + tx, tz: at.tz + tz }));

describe('DemoWorldbuilding', () => {
	it('says what the ground is to the land plan: flat, its ground, and a coast by the water', () => {
		const { craft } = meadow();
		assert.deepEqual(craft.getGroundFacts([5.5, 30.5]).facts, ['flat', 'meadow'], 'past the map, as its edge goes on');
		assert.deepEqual(craft.getGroundFacts([5.5, 14.5]).facts, ['flat', 'meadow', 'coast']);
		assert.deepEqual(craft.getGroundFacts([5.5, 8.5]).facts, ['water']);
		assert.deepEqual(craft.getGroundFacts([5.5, 3.5]).facts, ['flat', 'meadow', 'coast'], 'a wall built there is no hill');
	});

	it('draws the land plan where it says, growing the map, and gives the ground back where it no longer says anything', () => {
		const { world, craft } = meadow();
		const plan = new LandPlan({ kinds: { forest: {} } });
		const [site] = plan.nearestSites([40, 40], 1);
		const area = plan.areaOf(plan.zone({ name: 'Greenwood', kind: 'forest', size: 'small', at: site!.id }));
		const before = world.terrain.tileAt({ tx: 5, tz: 5 });
		assert.equal(craft.land(area, plan).ok, true);
		assert.notEqual(world.terrain.tileAtWorld(site!.point[0]!, site!.point[1]!), undefined, 'the map grew to hold it');
		const zoned = world.terrain.tileAtWorld(site!.point[0]!, site!.point[1]!);
		assert.equal(craft.land(area, new LandPlan({ kinds: { forest: {} } })).ok, true);
		assert.notEqual(world.terrain.tileAtWorld(site!.point[0]!, site!.point[1]!), zoned);
		assert.equal(world.terrain.tileAt({ tx: 5, tz: 5 }), before);
	});

	it('puts each lot\'s fill on it, takes it off a lot built on by hand, and all of it away with its zone', () => {
		const { world, craft } = meadow();
		const plan = new LandPlan({ kinds: LAND_KINDS });
		const [site] = plan.nearestSites([40, 40], 1);
		const area = plan.areaOf(plan.zone({ name: 'Oakham', kind: 'town', size: 'tiny', at: site!.id }));
		craft.land(area, plan);
		const lots = plan.lots();
		const filled = ():string[] => lots.map((lot) => `${lot.name}${lot.fill}`).filter((id) => findObject(world, id) !== undefined);
		assert.ok(lots.length > 0);
		assert.deepEqual(filled(), lots.map((lot) => `${lot.name}${lot.fill}`));
		const [first] = lots;
		plan.setHandBuilt([first!.name]);
		craft.land(first!, plan);
		assert.deepEqual(filled(), lots.slice(1).map((lot) => `${lot.name}${lot.fill}`));
		craft.land(area, new LandPlan({ kinds: LAND_KINDS }));
		assert.deepEqual(filled(), []);
	});

	it('keeps the house of a lot whole when the land is drawn again, paves no lot along a road, and leaves a lot a river runs over empty', () => {
		const { world, craft } = meadow();
		const plan = new LandPlan(DEMO_LAND);
		const [site] = plan.nearestSites([40, 40], 1);
		const area = plan.areaOf(plan.zone({ name: 'Oakham', kind: 'town', size: 'small', at: site!.id }));
		craft.land(area, plan);
		const floors = ():number => tilesIn(area).filter((at) => world.terrain.tileAt(at)?.def === 'plank').length;
		const floored = floors();
		assert.ok(floored > 0);
		craft.land(area, plan);
		assert.equal(floors(), floored);
		const isOn = (lot:LandLot, defs:readonly string[]):boolean => tilesIn(lot).some((at) => defs.includes(world.terrain.tileAt(at)?.def ?? ''));
		plan.line({ kind: 'road', from: 'Oakham', to: 'East', points: [site!.id, site!.neighbors.east].map((id) => plan.getSite(id).point) });
		craft.land(area, plan);
		assert.deepEqual(plan.lots().filter((lot) => lot.fill === undefined || isOn(lot, [PAVING.def])), []);
		plan.line({ kind: 'river', from: 'Oakham', to: 'East', points: plan.pointsThrough([site!.id, site!.neighbors.east]) });
		craft.land(area, plan);
		const crossed = plan.lots().filter((lot) => isOn(lot, ['water', 'bridge']));
		assert.ok(crossed.length > 0);
		assert.deepEqual(crossed.filter((lot) => lot.fill !== undefined), []);
		assert.deepEqual(plan.lots().filter((lot) => lot.fill === undefined).map((lot) => lot.name), crossed.map((lot) => lot.name));
	});

	it('leaves a lot\'s house to the hand once moved or taken away: no drawing of the land takes it or puts it back, but undo', () => {
		const { world, craft } = meadow();
		const plan = new LandPlan(DEMO_LAND);
		const [site] = plan.nearestSites([40, 40], 1);
		const area = plan.areaOf(plan.zone({ name: 'Oakham', kind: 'town', size: 'small', at: site!.id }));
		craft.land(area, plan);
		const [lot, other] = plan.lots().filter((one) => one.fill === 'Cottage' && findObject(world, `${one.name}${one.fill}`));
		const [house, moved] = [lot!, other!].map((one) => `${one.name}${one.fill}`);
		const floors = ():number => tilesIn(area).filter((at) => world.terrain.tileAt(at)?.def === 'plank').length;
		const before = floors();
		const removed = craft.remove(house);
		const away = craft.move(moved, { point: [8, 4], asked: {} });
		assert.equal(removed.ok && away.ok, true);
		plan.setHandBuilt([lot!.name, other!.name]);
		craft.land(area, plan);
		assert.equal(findObject(world, house), undefined);
		assert.notEqual(findObject(world, moved), undefined, 'the house moved away stands');
		assert.ok(removed.ok && away.ok);
		removed.undo!();
		away.undo!();
		plan.setHandBuilt([]);
		craft.land(area, plan);
		assert.deepEqual([house, moved].map((id) => findObject(world, id) !== undefined), [true, true]);
		assert.equal(floors(), before);
	});

	it('fences a zone round, and takes the fence away with the zone', () => {
		const { world, craft } = meadow();
		const plan = new LandPlan({ kinds: LAND_KINDS });
		const [site] = plan.nearestSites([40, 40], 1);
		const area = plan.areaOf(plan.zone({ name: 'Lea', kind: 'meadow', size: 'small', at: site!.id, border: 'fence' }));
		const fenced = ():number => tilesIn(area).filter((at) => world.terrain.tileAt(at)?.def === 'wood_wall').length;
		craft.land(area, plan);
		assert.ok(fenced() > 0);
		craft.land(area, new LandPlan({ kinds: LAND_KINDS }));
		assert.equal(fenced(), 0);
	});

	it('raises a zone its kind\'s levels, with stairs up its edge but where its border is a cliff', () => {
		const { world, craft } = meadow();
		const plan = new LandPlan({ kinds: { hill: { elevation: 1 } } });
		const [site] = plan.nearestSites([40, 40], 1);
		const tiles = (border?:string) => {
			const area = plan.areaOf(plan.zone({ name: 'Knoll', kind: 'hill', size: 'small', at: site!.id, ...border && { border } }));
			assert.equal(craft.land(area, plan).ok, true);
			return tilesIn(area).map((at) => ({ tile: world.terrain.tileAt(at), zone: plan.at([at.tx + 0.5, at.tz + 0.5]).zone }));
		};
		const sloped = tiles();
		assert.ok(sloped.filter(({ zone }) => zone === 'Knoll').every(({ tile }) => tile!.height === 1));
		assert.ok(sloped.filter(({ zone, tile }) => zone === 'Knoll' && tile!.def !== 'stairs').every(({ tile }) => !tile!.blocked && TERRAIN[tile!.def].land), 'its meadow a clifftop, for the lawn lies on the ground line');
		assert.ok(sloped.some(({ tile }) => tile?.def === 'stairs'));
		assert.ok(sloped.filter(({ zone, tile }) => zone === undefined && tile && !tile.blocked).every(({ tile }) => tile!.height === 0));
		const cliffed = tiles('cliff');
		assert.ok(cliffed.filter(({ zone }) => zone === 'Knoll').every(({ tile }) => tile!.height === 1 && tile!.def !== 'stairs'));
	});

	it('raises what stands on the ground it raises: a thing, a tree drawn with its chunk and a prop, not one on another', () => {
		const { world, craft } = meadow();
		const plan = new LandPlan({ kinds: { hill: { elevation: 1 } } });
		const [site] = plan.nearestSites([40, 40], 1);
		const area = plan.areaOf(plan.zone({ name: 'Knoll', kind: 'hill', size: 'small', at: site!.id }));
		// The map grown first to hold the spot, a level meadow.
		const meadowPlan = new LandPlan({ kinds: { meadow: {} } });
		meadowPlan.zone({ name: 'Lea', kind: 'meadow', size: 'small', at: site!.id });
		assert.equal(craft.land(area, meadowPlan).ok, true);
		const [x, z] = [Math.floor(site!.point[0]!) + 0.5, Math.floor(site!.point[1]!) + 0.5];
		for (const [kind, id, point] of [['Chest', 'Chest1', [x, z]], ['Tree', 'Oak1', [x + 1, z]], ['Well', 'Well1', [x, z + 1]]] as const) {
			assert.equal(craft.spawn(kind, id, { point: [...point], asked: {} }).ok, true, id);
		}
		assert.equal(craft.spawn('Apple', 'Apple1', { point: [x, z], asked: { on: findObject(world, 'Chest1') } }).ok, true);
		const apple = findObject(world, 'Apple1')!.transform.position.y;
		assert.equal(craft.land(area, plan).ok, true);
		const ground = (px:number, pz:number):number => world.terrain.sample(px, pz)!.worldY;
		assert.ok(Math.abs(findObject(world, 'Chest1')!.transform.position.y - (ground(x, z) - GRASS_Y)) < 1e-9, 'the thing');
		assert.ok(findObject(world, 'Chest1')!.transform.position.y > 0);
		assert.ok(Math.abs(findObject(world, 'Oak1')!.transform.position.y - (ground(x + 1, z) - GRASS_Y)) < 1e-9, 'the tree');
		assert.ok(Math.abs(world.terrain.plan.props.find((spot) => spot.name === 'Well1')!.y - ground(x, z + 1)) < 1e-9, 'the prop');
		assert.equal(findObject(world, 'Apple1')!.transform.position.y - findObject(world, 'Chest1')!.transform.position.y, apple, 'on the chest, moving with it');
	});

	it('works a zone\'s stairs out again as the ground round them changes: none where woods laid by hand close the way down', () => {
		const { world, craft } = meadow();
		const plan = new LandPlan({ kinds: { hill: { elevation: 1 } } });
		const [site] = plan.nearestSites([40, 40], 1);
		const area = plan.areaOf(plan.zone({ name: 'Knoll', kind: 'hill', size: 'small', at: site!.id }));
		assert.equal(craft.land(area, plan).ok, true);
		const stair = tilesIn(area).find((at) => world.terrain.tileAt(at)?.def === 'stairs')!;
		const below = sidesOf(stair).filter((side) => world.terrain.tileAt(side)!.height < 1 && !world.terrain.tileAt(side)!.blocked);
		assert.ok(below.length > 0);
		const woods = below.map(({ tx, tz }, i) => craft.spawn('Woods', `Thicket${i}`, { point: [tx + 0.5, tz + 0.5], asked: {} }, i, { width: 1, depth: 1 }));
		assert.ok(woods.every((made) => made.ok));
		assert.notEqual(world.terrain.tileAt(stair)?.def, 'stairs', 'a clifftop where no way leads down');
		[...woods].reverse().forEach((made) => made.undo!());
		assert.equal(world.terrain.tileAt(stair)?.def, 'stairs', 'and the stair again once the way is open');
	});

	it('terraces a peak kind up its rings, with stairs up each step, and draws a tiny one a level', () => {
		const { world, craft } = meadow();
		const plan = new LandPlan({ kinds: { hill: { elevation: 2, rise: 'peak' } } });
		const [site] = plan.nearestSites([40, 40], 1);
		const tiles = (size:string) => {
			const area = plan.areaOf(plan.zone({ name: 'Knoll', kind: 'hill', size, at: site!.id }));
			assert.equal(craft.land(area, plan).ok, true);
			return tilesIn(area).filter(({ tx, tz }) => plan.at([tx + 0.5, tz + 0.5]).zone === 'Knoll').map((at) => ({ at, tile: world.terrain.tileAt(at)!, height: plan.at([at.tx + 0.5, at.tz + 0.5]).height }));
		};
		const large = tiles('large');
		assert.deepEqual(uniq(large.map(({ height }) => height)).sort(), [1, 2]);
		assert.ok(large.every(({ tile, height }) => tile.height === height));
		const upper = large.filter(({ at, height }) => height === 2 && sidesOf(at).some((side) => world.terrain.tileAt(side)?.height === 1 && !world.terrain.tileAt(side)!.blocked));
		assert.ok(upper.length > 0);
		assert.ok(upper.every(({ tile }) => tile.def === 'stairs'), 'a stair up every step between rings');
		assert.ok(tiles('tiny').every(({ tile }) => tile.height === 1));
	});

	it('sinks a zone its kind\'s levels, with stairs on its own edge up to the land round it', () => {
		const { world, craft } = meadow();
		const plan = new LandPlan({ kinds: { meadow: { elevation: -1 } } });
		const [site] = plan.nearestSites([40, 40], 1);
		const area = plan.areaOf(plan.zone({ name: 'Dell', kind: 'meadow', size: 'small', at: site!.id }));
		assert.equal(craft.land(area, plan).ok, true);
		const dell = tilesIn(area).filter(({ tx, tz }) => plan.at([tx + 0.5, tz + 0.5]).zone === 'Dell').map((at) => world.terrain.tileAt(at)!);
		assert.ok(dell.some((tile) => tile.def === 'stairs'));
		assert.ok(dell.every((tile) => tile.height === (tile.def === 'stairs' ? 0 : -1)));
	});

	it('runs a river as water, and a road across it on a footbridge', () => {
		const { world, craft } = meadow();
		const plan = new LandPlan({ lines: LAND_LINES });
		const [site] = plan.nearestSites([40, 40], 1);
		const { north, east, south, west } = site!.neighbors;
		plan.line({ kind: 'river', from: 'Spring', to: 'Lake', points: plan.pointsThrough([west, site!.id, east]) });
		plan.line({ kind: 'road', from: 'Mill', to: 'Ford', points: [north, site!.id, south].map((id) => plan.getSite(id).point) });
		const points = [north, east, south, west].map((id) => plan.getSite(id).point);
		const all = { min: [0, 1].map((k) => Math.min(...points.map((point) => point[k]!))), max: [0, 1].map((k) => Math.max(...points.map((point) => point[k]!))) };
		assert.equal(craft.land(all, plan).ok, true);
		const defs = new Set(tilesIn(all).map((at) => world.terrain.tileAt(at)?.def));
		assert.ok(['water', 'bridge', PAVING.def].every((def) => defs.has(def)), [...defs].join(', '));
	});

	it('gives a river a current down its line, and leaves a lake still', () => {
		const { world, craft } = meadow();
		const plan = new LandPlan({ lines: LAND_LINES });
		const [site] = plan.nearestSites([40, 40], 1);
		const lake = plan.areaOf(plan.zone({ name: 'Mere', kind: 'lake', size: 'small', at: site!.id }));
		const { west, east } = plan.getSite(site!.id).neighbors;
		const [from, to] = [west, east].map((id) => plan.getSite(id).point);
		plan.line({ kind: 'river', from: 'Spring', to: 'Sea', points: plan.pointsThrough([west, east]) });
		const all = { min: [Math.min(from![0]!, lake.min[0]!), Math.min(from![1]!, to![1]!, lake.min[1]!)], max: [Math.max(to![0]!, lake.max[0]!), Math.max(from![1]!, to![1]!, lake.max[1]!)] };
		assert.equal(craft.land(all, plan).ok, true);
		// The meadow's own still river on row 8, and the land grown past it, are the map's, not the plan's.
		const water = tilesIn(all).filter((at) => at.tz !== 8).map((at) => ({ at, tile: world.terrain.tileAt(at) })).filter(({ tile }) => tile?.def === 'water');
		const [running, still] = [water.filter(({ tile }) => tile!.flow), water.filter(({ tile }) => !tile!.flow)];
		assert.ok(running.length > 0 && still.length > 0, `${running.length} running, ${still.length} still`);
		const down = { x: to![0]! - from![0]!, z: to![1]! - from![1]! };
		for (const { at, tile } of running) {
			const { x, z } = tile!.flow!;
			assert.ok(Math.abs(Math.hypot(x, z) - 1) < 1e-9 && x * down.x + z * down.z > 0, `${at.tx}, ${at.tz} flows ${x}, ${z}`);
		}
		assert.ok(still.every(({ at }) => plan.at([at.tx + 0.5, at.tz + 0.5]).zone === 'Mere'), 'only the lake is still');
	});

	it('takes a road up a cliff by stairs, each from the road below', () => {
		const { world, craft } = meadow();
		const plan = new LandPlan({ lines: LAND_LINES, kinds: { hill: { elevation: 1 } } });
		const [site, next] = plan.nearestSites([40, 40], 2);
		const area = plan.areaOf(plan.zone({ name: 'Knoll', kind: 'hill', size: 'small', at: site!.id, border: 'cliff' }));
		plan.line({ kind: 'road', from: 'Knoll', to: 'Lea', points: [site!.point, next!.point] });
		const all = { min: [Math.min(area.min[0]!, next!.point[0]! - 4), Math.min(area.min[1]!, next!.point[1]! - 4)], max: [Math.max(area.max[0]!, next!.point[0]! + 4), Math.max(area.max[1]!, next!.point[1]! + 4)] };
		assert.equal(craft.land(all, plan).ok, true);
		const stairs = tilesIn(all).filter((at) => world.terrain.tileAt(at)?.def === 'stairs');
		assert.ok(stairs.length > 0);
		for (const at of stairs) {
			assert.ok(sidesOf(at).some((side) => world.terrain.tileAt(side)?.def === PAVING.def && world.terrain.tileAt(side)!.height === 0), `${at.tx}, ${at.tz}`);
		}
	});

	it('puts stairs up a zone\'s edge where land the plan no longer raises goes back down beside it', () => {
		const { world, craft } = meadow();
		const kinds = { hill: { elevation: 1 } };
		const large = new LandPlan({ kinds });
		const [site] = large.nearestSites([40, 40], 1);
		const area = large.areaOf(large.zone({ name: 'Knoll', kind: 'hill', size: 'large', at: site!.id }));
		assert.equal(craft.land(area, large).ok, true);
		const small = new LandPlan({ kinds });
		small.zone({ name: 'Knoll', kind: 'hill', size: 'small', at: site!.id });
		assert.equal(craft.land(area, small).ok, true);
		const isKnoll = ({ tx, tz }:TileCoord):boolean => small.at([tx + 0.5, tz + 0.5]).zone === 'Knoll';
		const isLow = (at:TileCoord):boolean => {
			const tile = world.terrain.tileAt(at);
			return !isKnoll(at) && !!tile && !tile.blocked && tile.height < 1;
		};
		const edges = tilesIn(area).filter((at) => isKnoll(at) && sidesOf(at).some(isLow));
		assert.ok(edges.length > 0);
		for (const at of edges) {
			assert.equal(world.terrain.tileAt(at)?.def, 'stairs', `${at.tx}, ${at.tz}`);
		}
	});

	it('spawns a kit thing by name where it is put, turned as asked, and moves it back on undo', () => {
		const { world, craft } = meadow();
		assert.equal(craft.spawn('Chest', 'Chest1', { point: [3.2, 4.5], facing: EAST, asked: {} }).ok, true);
		const chest = findObject(world, 'Chest1')!;
		assert.deepEqual([chest.transform.position.x, chest.transform.position.z], [3.2, 4.5]);
		assert.ok(Math.abs(chest.transform.yaw + Math.PI / 2) < 1e-9, 'faces east');
		const moved = craft.move('Chest1', { point: [6.5, 4.5] });
		assert.equal(chest.transform.position.x, 6.5);
		moved.undo!();
		assert.equal(chest.transform.position.x, 3.2);
	});

	it('puts a well in the map\'s plan, named so it is seen, and takes it out of the plan again', () => {
		const { world, craft } = meadow();
		const made = craft.spawn('Well', 'Well1', { point: [5.5, 5.5], asked: {} });
		syncFurniture(world);
		assert.ok(world.terrain.plan.props.some((spot) => spot.prop === 'well' && spot.name === 'Well1'));
		assert.ok(findObject(world, 'Well1'), 'named as asked');
		// Moved, it moves in the plan, the map drawing it there, by the same name.
		const moved = craft.move('Well1', { point: [8.5, 5.5] });
		syncFurniture(world);
		assert.deepEqual(world.terrain.plan.props.filter((spot) => spot.prop === 'well').map((spot) => [spot.x, spot.z]), [[8.5, 5.5]]);
		assert.equal(findObject(world, 'Well1')?.transform.position.x, 8.5);
		moved.undo!();
		syncFurniture(world);
		assert.equal(findObject(world, 'Well1')?.transform.position.x, 5.5);
		const gone = craft.remove('Well1');
		syncFurniture(world);
		assert.deepEqual([world.terrain.plan.props.some((spot) => spot.prop === 'well'), findObject(world, 'Well1')], [false, undefined]);
		gone.undo!();
		made.undo!();
		syncFurniture(world);
		assert.equal(world.terrain.plan.props.some((spot) => spot.prop === 'well'), false);
	});

	it('digs open ground where it asks, past the map\'s edge too, as a place by its name', () => {
		const { world, craft } = meadow();
		// The meadow is one chunk, 16 by 16: a wall along its north edge. This clears the wall and runs 4 cells past the west edge.
		const made = craft.dig({ id: 'Yard', width: 8, depth: 4, at: { point: [0, 1], asked: {} }, asked: {} });
		assert.equal(made.ok, true);
		assert.equal(world.terrain.tileAtWorld(-3.5, 0.5)?.def, 'grass', 'new ground past the edge');
		assert.equal(world.terrain.tileAtWorld(1.5, 0.5)?.def, 'grass', 'the wall cleared');
		assert.ok(findObject(world, 'Yard'), 'a place by its name');
		made.undo!();
		assert.equal(world.terrain.tileAtWorld(1.5, 0.5)?.def, 'wall');
		// Dug apart from the map, the wall between is opened as wide as it, and only there.
		const apart = craft.dig({ id: 'Field', width: 4, depth: 4, at: { point: [6, -6], asked: {} }, asked: {} });
		assert.deepEqual([3.5, 4.5, 7.5, 8.5].map((x) => world.terrain.tileAtWorld(x, 0.5)?.def), ['wall', 'grass', 'grass', 'wall']);
		assert.equal(world.terrain.tileAtWorld(5.5, 1.5)?.def, 'grass');
		assert.equal(world.terrain.tileAtWorld(12.5, -6)?.def, 'wall', 'past the edge, the land goes on as the edge was');
		apart.undo!();
		assert.equal(world.terrain.tileAtWorld(5.5, 0.5)?.def, 'wall');
		// Off the map's corner, the map grows to a rectangle again: no square left without ground.
		craft.dig({ id: 'Corner', width: 2, depth: 2, at: { point: [-8, -8], asked: {} }, asked: {} });
		assert.deepEqual(world.terrain.chunks.map((c) => `${c.origin.cx},${c.origin.cz}`).sort(), ['-1,-1', '-1,0', '0,-1', '0,0']);
	});

	it('turns the land past an edge, ground dug out there with it, and takes a dug place back to the land, its chunks with it', () => {
		const { world, craft } = meadow();
		const dials = new Registry<Dial<unknown>>();
		craft.addDials(dials);
		const north = dials.get('beyond_north')!;
		assert.equal(north.get('Gamemaster'), 'meadow', 'the edge row is a wall: none of the lands, so a meadow');
		const field = craft.dig({ id: 'Field', width: 4, depth: 4, at: { point: [6, -6], asked: {} }, asked: {} });
		assert.equal(world.terrain.tileAtWorld(12.5, -6)?.def, 'wall', 'as the edge goes on');
		const sea = north.set('water', 'Gamemaster');
		assert.deepEqual([world.terrain.tileAtWorld(12.5, -6)?.def, world.terrain.tileAtWorld(5.5, -6)?.def], ['water', 'grass'], 'the dug ground stays');
		const sea2 = dials.get('beyond_east')!.set('water', 'Gamemaster');
		const east = planOutskirts(world.terrain, 'meadow').land.filter((rect) => rect.out.x > 0 && rect.out.z === 0);
		assert.deepEqual(uniq(east.map((rect) => `${rect.surface} ${rect.height}`)), ['water 0'], 'water past the wall\'s end lies at the ground\'s height, not the wall\'s top');
		sea2.undo!();
		const gone = craft.remove('Field');
		assert.deepEqual([gone.ok, world.terrain.chunks.length, findObject(world, 'Field')], [true, 1, undefined], 'back to the one chunk');
		gone.undo!();
		assert.equal(world.terrain.tileAtWorld(12.5, -6)?.def, 'water', 'dug again, past the edge as it is set now');
		sea.undo!();
		assert.equal(world.terrain.tileAtWorld(12.5, -6)?.def, 'wall');
		field.undo!();
	});

	it('draws on its map the land under a wall where the wall stands, the wall as its line over it', () => {
		const { world, craft } = meadow();
		assert.equal(craft.spawn('Wall', 'Dyke', { point: [8, 4.5], asked: { path: [[2, 4.5], [14, 4.5]] } }, 1, {}).ok, true);
		assert.equal(world.terrain.tileAtWorld(8.5, 4.5)?.def, 'wall');
		const drawn = drawMap(world, 'Gamemaster', { from: [0, 0], to: [16, 16], zoom: 1 }, craft.getBuiltLand())!;
		assert.equal(drawn.colors[4]![8], tileFill('grass', false, 0), 'the meadow it stands in');
		assert.ok(drawn.landmarks.some((mark) => mark.id === 'Dyke' && mark.line), 'and the wall as its line');
	});

	it('puts a house taken away back by undo under the ground laid round it since', () => {
		const { world, craft } = meadow();
		assert.equal(craft.spawn('House', 'Hut', { point: [8.5, 12.5], facing: [0, 1], asked: {} }, 1, { width: 4, depth: 4 }).ok, true);
		const grove = craft.spawn('Woods', 'Grove', { point: [4.5, 12.5], asked: {} }, 2, { width: 6, depth: 6 });
		assert.equal(grove.ok, true, showNamingText(grove.reason ?? ''));
		const look = ():string => range(6).map((z) => range(10).map((x) => world.terrain.tileAtWorld(x + 1.5, z + 9.5)?.def[0]).join('')).join('|');
		const was = look();
		assert.match(was, /f/, 'the woods reach the clearing round the house');
		craft.remove('Hut').undo!();
		assert.equal(look(), was);
	});

	it('spawns any of the kit: a tree drawn with its chunk, a lit brazier, every prop by name', () => {
		const { world, craft } = meadow();
		const chunk = world.terrain.chunks[0]!;
		const tree = craft.spawn('Tree', 'Oak1', { point: [4.3, 4.6], asked: {} });
		assert.ok(chunk.entities.some((ent) => ent.def === 'tree' && ent.name === 'Oak1') && findObject(world, 'Oak1'));
		assert.equal(world.terrain.sample(4.5, 4.5)?.blocked, true, 'its cell is blocked');
		tree.undo!();
		assert.equal(chunk.entities.some((ent) => ent.def === 'tree'), false);
		const fires = world.objects.length;
		craft.spawn('Brazier', 'Brazier1', { point: [6.5, 4.5], asked: {} });
		craft.spawn('FallenColumn', 'Column1', { point: [8.5, 4.5], asked: {} });
		syncFurniture(world);
		assert.ok(findObject(world, 'Brazier1') && findObject(world, 'Column1'), 'named as asked');
		assert.ok(world.objects.length >= fires + 3, 'the brazier lit');
	});

	it('lays ground in a shape: round and oval are the ellipse of their size, a ring its rim', () => {
		const { world, craft } = meadow();
		/** The rows of the sand `params` lay, taken up again. */
		const drawn = (params:{ [arg:string]:StepArg }, asked = {}):string[] => {
			const made = craft.spawn('Sand', 'Sand1', { point: [7.5, 4.5], asked }, 0, params);
			const rows = range(16).map((z) => range(16).map((x) => (world.terrain.tileAtWorld(x + 0.5, z + 0.5)?.def === 'sand' ? 'o' : ' ')).join('').trim());
			made.undo!();
			assert.equal(world.terrain.chunks.flatMap((c) => c.tiles).some((tile) => tile.def === 'sand'), false, 'taken up whole');
			return rows.filter(Boolean);
		};
		const disc = ['ooo', 'ooooo', 'ooooo', 'ooooo', 'ooo'];
		assert.deepEqual(drawn({ shape: 'round', width: 5, depth: 5 }), disc);
		assert.deepEqual([drawn({ shape: 'round', radius: 2 }), drawn({ shape: 'round', radius: 2.5 }), drawn({ radius: 2 }), drawn({ shape: 'round', width: 5 }), drawn({ shape: 'round' }, { paces: 2 })], [disc, disc, disc, disc, disc]);
		assert.deepEqual([4, 4.5, 3.5].map((radius) => drawn({ shape: 'round', radius }).length), [9, 9, 7], 'half a pace ends within the last cell');
		assert.deepEqual(drawn({ shape: 'round', width: 5, depth: 5, radius: 4 }), disc, 'width and depth come first');
		const oval = drawn({ shape: 'oval', width: 9, depth: 5 });
		assert.deepEqual([oval, oval.length, oval[2]], [drawn({ shape: 'round', width: 9, depth: 5 }), 5, 'ooooooooo']);
		assert.deepEqual(drawn({ shape: 'ring', radius: 2 }), ['ooo', 'o   o', 'o   o', 'o   o', 'ooo']);
		assert.match(drawn({ shape: 'ring', radius: 4 })[4]!, /^oo {5}oo$/, 'a rim of two cells');
		assert.deepEqual([drawn({ width: 3, depth: 2 }), drawn({ width: 3, depth: 2 }, { paces: 4 })], [['ooo', 'ooo'], ['ooo', 'ooo']], 'else a rectangle');
	});

	it('leaves the gate in a wall open when a wall laid over it is taken away again', () => {
		const { world, craft } = meadow();
		craft.spawn('Wall', 'Wall1', { point: [4.5, 11.5], asked: { path: [[2.5, 11.5], [6.5, 11.5]] } });
		craft.spawn('Gate', 'Gate1', { point: [4.5, 11.5], asked: {} });
		const over = craft.spawn('Wall', 'Wall2', { point: [4.5, 11.5], asked: { path: [[3.5, 11.5], [5.5, 11.5]] } });
		assert.equal(over.ok, true, showNamingText(over.reason ?? ''));
		over.undo!();
		assert.equal(world.terrain.tileAtWorld(4.5, 11.5)?.def, 'floor', 'the way through the gate');
	});

	it('builds of tiles: a pond, a wall with a gate in it, and a roofed house with its door where it faces', () => {
		const { world, craft } = meadow();
		const pond = craft.spawn('Pond', 'Pond1', { point: [4, 4], asked: {} }, 0, { width: 2, depth: 2 });
		assert.deepEqual([3.5, 4.5].map((x) => world.terrain.tileAtWorld(x, 3.5)?.def), ['water', 'water']);
		pond.undo!();
		assert.equal(world.terrain.tileAtWorld(3.5, 3.5)?.def, 'grass');
		craft.spawn('Wall', 'Wall1', { point: [4.5, 11.5], asked: { path: [[2.5, 11.5], [6.5, 11.5]] } });
		assert.deepEqual([2.5, 6.5, 7.5].map((x) => world.terrain.tileAtWorld(x, 11.5)?.def), ['wall', 'wall', 'grass']);
		craft.spawn('Gate', 'Gate1', { point: [4.5, 11.5], asked: {} });
		assert.ok(findObject(world, 'Gate1') && world.terrain.tileAtWorld(4.5, 11.5)?.def === 'floor', 'a way through the wall');
		const dug = craft.dig({ id: 'Court', width: 4, depth: 4, at: { point: [6, 11], asked: {} }, asked: {} });
		assert.deepEqual([dug.ok, showNamingText(dug.reason ?? ''), world.terrain.tileAtWorld(6.5, 11.5)?.def], [false, 'that spot is taken by Wall1: build beside it or round its end, never across it', 'wall'], 'no dig takes a wall down');
		assert.equal(showNamingText(craft.spawn('QuestBoard', 'Board1', { point: [3.5, 4.5], asked: {} }).reason ?? ''), 'it hangs on a wall: put it against one');
		craft.spawn('QuestBoard', 'Board2', { point: [6.5, 10.5], asked: {} });
		const isUp = ():boolean => world.terrain.plan.props.some((p) => p.name === 'Board2');
		assert.ok(isUp(), 'hung on the wall');
		const gone = craft.remove('Wall1');
		assert.equal(isUp(), false, 'taken down with its wall');
		assert.equal(craft.remove('Gate1').ok, true, 'its gate went with it');
		gone.undo!();
		assert.ok(isUp() && findObject(world, 'Gate1'), 'up again with it, its gate too');
		const house = craft.spawn('House', 'Bakery', { point: [8, 4], facing: [0, 1], asked: {} }, 0, { width: 5, depth: 4 });
		assert.ok(findObject(world, 'BakeryDoor') && findObject(world, 'Bakery'), 'its door, and the house named after it');
		house.undo!();
		assert.equal(findObject(world, 'Bakery'), undefined);
	});

	it('takes back an item it put in a chest, and leaves the others when that one was taken out', () => {
		const { world, craft } = meadow();
		craft.spawn('Chest', 'Chest1', { point: [3.5, 4.5], asked: {} });
		const bag = findObject(world, 'Chest1')!.getComponent(Container)!;
		const [taken, kept] = ['Apple1', 'Apple2'].map((id) => craft.spawn('Apple', id, { point: [3.5, 4.5], asked: { in: 'Chest1' } }));
		bag.contents.shift();
		taken.undo!();
		assert.deepEqual(bag.contents.map((item) => item.id), ['Apple2']);
		kept.undo!();
		assert.deepEqual(bag.contents, []);
	});

	it('takes a thing away and puts it back whole on undo', () => {
		const { world, craft } = meadow();
		craft.spawn('Torch', 'Torch1', { point: [5.5, 5.5], asked: {} });
		const torch = findObject(world, 'Torch1')!;
		const gone = craft.remove('Torch1');
		assert.equal(findObject(world, 'Torch1'), undefined);
		gone.undo!();
		assert.equal(findObject(world, 'Torch1'), torch);
	});

	it('keeps a town\'s fills what its lots repel apart, and every fill what a wall repels off the border the plan drew, or leaves its lot empty', async () => {
		const { host, world, craft } = meadow();
		const { director, run } = gamemaster(host, craft, undefined, DEMO_LAND);
		addNamed(world, 'Post', 40, 40);
		assert.equal((await run('zone(Oakham, kind=town, size=small, at=Post, border=wall)')).status, 'ok');
		const plan = director.getWorldbuilding()!.land!;
		const area = plan.areaOf(plan.getZone('Oakham')!);
		const thin = (lot:LandLot):TileCoord[] => tilesIn(lot).filter((at) => TERRAIN[world.terrain.tileAt(at)?.def ?? 'grass'].thin);
		const houses = plan.lots().filter((lot) => findObject(world, `${lot.name}${lot.fill}`) && lot.fill !== 'Well').map(thin).filter((cells) => cells.length > 0);
		assert.ok(houses.length > 1);
		const stone = tilesIn(area).filter((at) => world.terrain.tileAt(at)?.def === 'wall');
		assert.ok(stone.length > 0, 'a border wall');
		const away = (a:readonly TileCoord[], b:readonly TileCoord[]):number => Math.min(...a.flatMap((p) => b.map((q) => Math.max(Math.abs(p.tx - q.tx), Math.abs(p.tz - q.tz)))));
		assert.ok(houses.every((cells) => away(cells, stone) > 3), 'three cells off the wall');
		const gaps = houses.flatMap((cells, i) => houses.slice(i + 1).map((other) => away(cells, other) - 1));
		assert.equal(Math.min(...gaps), LAND_KINDS.town!.layout === 'grid' ? LAND_KINDS.town!.repels?.building : undefined, 'a town\'s houses keep what its lots repel, closer than lone ones');
	});

	it('builds a town of houses on every lot, one well on its square, and each yard\'s props beside their own house', async () => {
		const { host, world, craft } = meadow();
		const { director, run } = gamemaster(host, craft, undefined, DEMO_LAND);
		addNamed(world, 'Post', 40, 100);
		assert.equal((await run('zone(Oakham, kind=town, size=medium, at=Post)')).status, 'ok');
		const lots = director.getWorldbuilding()!.land!.lots();
		assert.deepEqual(lots.filter((lot) => !findObject(world, `${lot.name}${lot.fill}`)), [], 'what a yard puts down keeps no house off its lot');
		const props = world.terrain.plan.props;
		assert.equal(props.filter((spot) => spot.prop === 'well').length, 1);
		const houses = sceneBuildings(world.terrain).map(({ walls }) => walls);
		const away = ({ x, z }:{ x:number; z:number }):number => Math.min(...houses.map((w) => Math.max(w.minX - x, x - w.maxX, w.minZ - z, z - w.maxZ, 0)));
		assert.deepEqual(props.filter((spot) => spot.prop !== 'well' && away(spot) > 4), [], 'a yard reaches 3 cells out from its walls');
	});

	it('turns down a spot in the water or in a wall, and takes open ground and the land past the map', () => {
		const { craft } = meadow();
		const said = (point:number[]):string | undefined => craft.settle({ point, asked: {} }, (id) => id, { verb: 'spawn', args: {}, seed: 0 }) as string | undefined;
		assert.equal(said([4.5, 8.5]), 'that spot is in the water');
		assert.match(said([4.5, 0.5]) ?? '', /^that spot is in a wall or the woods: dig a clearing there/);
		assert.equal(said([40, 40]), undefined);
		assert.equal(said([-3.5, 8.5]), 'that spot is in the water', 'past the map, where its river goes on');
		assert.equal(said([4.5, 4.5]), undefined);
	});

	it('makes the ground past the map\'s edge the land drawn there, clearing only what is in the way', () => {
		const { world, craft } = meadow();
		craft.spawn('Chest', 'North', { point: [4.5, -2.5], asked: {} });
		assert.equal(world.terrain.tileAt({ tx: 4, tz: -3 })?.def, 'grass', 'past a wall, cleared');
		const beach = new DemoWorld();
		beach.terrain.register(decodeGlyphChunk({ id: 'beach', origin: { cx: 0, cz: 0 }, legend: { '.': { def: 'sand' as const, height: 0 } }, tiles: range(16).map(() => '.'.repeat(16)) }).chunk);
		const sandy = new DemoWorldbuilding({ world: beach, hooks: {} } as unknown as GameHost, []);
		assert.equal(sandy.spawn('Chest', 'Chest1', { point: [-1.5, 4.5], asked: {} }).ok, true);
		assert.equal(beach.terrain.tileAt({ tx: -2, tz: 4 })?.def, 'sand', 'past a beach, more beach');
	});

	it('grows the map to hold what is put past its edge, says how far past which edge, and takes the ground back with it', () => {
		const { world, craft } = meadow();
		const note = (made:Made):string => showNamingText(made.note ?? '', (id) => id);
		const made = craft.spawn('Chest', 'Chest1', { point: [-1.5, 4.5], asked: {} });
		assert.equal(made.ok, true);
		assert.equal(note(made), 'it stands 2 paces past the map\'s west edge: the map grew to hold it');
		assert.equal(world.terrain.tileAt({ tx: -2, tz: 4 })?.def, 'grass');
		const moved = craft.move('Chest1', { point: [20.5, 20.5] });
		assert.equal(note(moved), 'it stands 5 paces past the map\'s south edge and 5 past its east edge: the map grew to hold it');
		moved.undo!();
		assert.equal(world.terrain.tileAt({ tx: 20, tz: 20 }), undefined, 'the ground made for the move goes with it');
		assert.equal(findObject(world, 'Chest1')?.transform.position.x, -1.5);
		made.undo!();
		assert.equal(findObject(world, 'Chest1'), undefined);
		assert.equal(world.terrain.tileAt({ tx: -2, tz: 4 }), undefined, 'and the ground made for the spawn with it');
	});

	it('lets a gamemaster spawn, move and copy past the map, and takes the ground back when a chain fails', async () => {
		const { host, world, craft } = meadow();
		const { run } = gamemaster(host, craft);
		addNamed(world, 'Tower', 4.5, 4.5);
		const said = async (text:string):Promise<string> => {
			const done = await run(text);
			return `${done.status}: ${showNamingText(done.reason ?? '')}`;
		};
		assert.equal(await said('spawn(Chest, from=Tower, toward=west, distance=8, as=Box)'), 'ok: made Box (it stands 4 paces past the map\'s west edge: the map grew to hold it)');
		assert.match(await said('move(Box, from=Tower, toward=north, distance=10)'), /^ok: it stands \d+ paces? past the map's north edge: the map grew to hold it/);
		assert.match(await said('copy(Box, as=Twin, from=Tower, toward=east, distance=20)'), /^ok: made Twin \(it stands \d+ paces? past the map's east edge: the map grew to hold it/);
		const chained = await run('spawn(Chest, from=Tower, toward=south, distance=30, as=Far) && spawn(Chest, from=Tower, toward=south, distance=4)');
		assert.equal(chained.status, 'failed');
		assert.equal(findObject(world, 'Far'), undefined);
		assert.equal(world.terrain.tileAtWorld(4.5, 34.5), undefined, 'the ground made for what the chain took back goes with it');
	});

	it('gives the library a thing\'s collider as its shape, turned back from its yaw', () => {
		const { host, craft } = meadow();
		craft.spawn('Chest', 'Chest1', { point: [3.5, 4.5], facing: EAST, asked: {} });
		craft.spawn('Torch', 'Torch1', { point: [5.5, 5.5], asked: {} });
		const shapesOf = (id:string) => gameWorld(host).geometry!.getShapes!(findObject(host.world, id)!);
		const [box] = shapesOf('Chest1')!;
		assert.equal(box.type, 'box');
		assert.deepEqual(box.type === 'box' && box.extent.map((v) => round(v, 2)), [0.7, 0.48]);
		// Facing east, the world's north is on its left.
		assert.deepEqual(box.facing?.map((v) => Math.round(v) + 0), [-1, 0]);
		assert.deepEqual(shapesOf('Torch1'), [{ type: 'sphere', radius: 0.2 }]);
	});

	it('puts what lands on a thing on top of it, moving with it', () => {
		const { world, craft } = meadow();
		craft.spawn('Chest', 'Chest1', { point: [3.5, 4.5], asked: {} });
		craft.spawn('Apple', 'Apple1', { point: [3.5, 4.5], asked: {} });
		const [chest, apple] = [findObject(world, 'Chest1')!, findObject(world, 'Apple1')!];
		assert.equal(apple.parent, chest);
		assert.equal(apple.transform.position.y, chest.transform.position.y + 0.5);
		craft.move('Chest1', { point: [6.5, 4.5] });
		assert.equal(apple.transform.position.x, 6.5, 'the apple goes with the chest');
	});

	it('lets a gamemaster spawn a chest and an apple on it through the director', async () => {
		const { host, world, craft } = meadow();
		const { director, run } = gamemaster(host, craft, 'Tower');
		const made = await run('spawn(Chest, from=Tower, as=Box)');
		assert.equal(made.status, 'failed', 'no Tower to put it by');
		addNamed(world, 'Tower', 4.5, 4.5);
		// Numbered after its kind, though every kit chest is called Chest: a free number is never taken for one of them.
		assert.equal((await run('spawn(Chest, from=Tower)\nspawn(Chest, from=Tower, toward=east, distance=3)')).status, 'ok');
		assert.ok(findObject(world, 'Chest1') && findObject(world, 'Chest2') && findObject(world, 'Chest1') !== findObject(world, 'Chest2'));
		assert.equal((await run('spawn(Apple, on=Chest1)')).status, 'ok');
		assert.equal(findObject(world, 'Apple1')?.parent, findObject(world, 'Chest1'));
		const seen = director.getWorldbuilding()!.seen({} as GameObject, 'Player', [{ id: 'Apple1', point: [0, 0], tags: [] }, { id: 'Chest1', point: [0, 0], tags: [] }]);
		assert.deepEqual([seen[0].attachedTo, seen[0].attachMode], ['Chest1', 'on'], 'sight sees it on the chest');
		// An item put in a chest goes into its pack.
		assert.equal((await run('spawn(Apple, in=Chest2)')).status, 'ok');
		assert.deepEqual(findObject(world, 'Chest2')?.getComponent(Container)?.contents.map((item) => item.name), ['Chest2Apple1']);
		const river = await run('spawn(Chest, from=Tower, toward=south, distance=4, as=Crate)');
		assert.deepEqual([river.status, showNamingText(river.reason ?? '')], ['failed', 'Chest: that spot is in the water (change from=, toward= or distance=)']);
		// A place it digs is there to build in at once, in the same chain, past the map's edge too.
		for (const dig of ['dig(Yard, width=4, depth=4, from=Tower, toward=east, distance=3)', 'dig(FarYard, width=15, depth=10, from=Tower, toward=southeast, distance=20)']) {
			const made = await run(`${dig} && spawn(Torch, in=${/dig\((\w+)/.exec(dig)![1]})`);
			assert.equal(made.status, 'ok', `${dig}: ${showNamingText(made.reason ?? '')}`);
		}
		// A dig turned down stops what && ties to it, and says why.
		const refused = await run('dig(OffYard, width=20, depth=10, from=Tower, toward=southeast, toward_amount=1) && spawn(Torch, in=OffYard)');
		assert.deepEqual([refused.verb, showNamingText(refused.reason ?? '')], ['dig', 'toward_amount is a share of the way to a thing: it needs from= and a thing in toward=']);
	});

	it('puts an item in a thing whose controls use it up, and one they do not use beside it', async () => {
		const { host, world, craft } = meadow();
		const { director, run } = gamemaster(host, craft);
		host.arc = director.withControls();
		addNamed(world, 'Cage', 4.5, 4.5);
		director.getControls()!.addPanel({ on: 'Cage', rows: [{ kind: 'button', name: 'Send', arc: [], uses: { Apple: 1 } }] });
		assert.equal((await run('spawn(Apple, in=Cage)')).status, 'ok');
		assert.deepEqual(findObject(world, 'Cage')?.getComponent(Container)?.contents.map((item) => item.name), ['CageApple1']);
		assert.equal((await run('spawn(Torch, in=Cage)')).status, 'ok');
		assert.equal(findObject(world, 'Cage')?.getComponent(Container)?.contents.length, 1, 'its controls use no torch');
		assert.ok(findObject(world, 'CageTorch1'), 'beside it');
		director.dispose();
	});

	it('tells a gamemaster how much of a wall it laid stands on water, and where, by the land under the wall', async () => {
		const { host, world, craft } = meadow();
		const { run } = gamemaster(host, craft);
		addNamed(world, 'Post', 4.5, 4.5);
		const made = await run('spawn(Wall, through=[Post, "Post.south4"])');
		assert.deepEqual([made.status, showNamingText(made.reason ?? '')], ['ok', 'made Wall1 (1 of its 5 paces is on water, at its south end)']);
		assert.equal(craft.getGround([4.5, 8.5]), 'water', 'the land under the wall');
	});

	it('moves a wall drawn in the water onto the shore beside it, where it stands on land', async () => {
		const { host, world, craft } = meadow();
		addNamed(world, 'Post', 4.5, 4.5);
		const { run } = gamemaster(host, craft);
		const made = await run('spawn(Wall, svg="M 2 8.5 L 10 8.5")');
		assert.deepEqual([made.status, showNamingText(made.reason ?? '')], ['ok', 'made Wall1'], 'no part of it on water');
		assert.equal(world.terrain.tileAtWorld(5.5, 8.5)?.def, 'water', 'the water stays');
	});

	it('reshapes no ground under the player as a camera, with no body to stand on it', () => {
		const { world, craft } = meadow();
		const player = new GameObject('Player', 'Player');
		player.addComponent(Named, { id: 'Player' });
		player.addComponent(PlayerInput);
		world.add(player);
		const [meadowGround, water] = [{ ground: 'meadow', height: 0, canStand: true }, { ground: 'water', height: 0, canStand: false }];
		assert.equal(craft.isReshaped(meadowGround, water, 'Player'), true, 'a player with a body');
		player.addComponent(Bodiless);
		assert.equal(craft.isReshaped(meadowGround, water, 'Player'), false);
	});

	it('finds a place drowned only where all its ground is water', () => {
		const { world, craft } = meadow();
		spawnRoom(world, { name: 'Ford', from: [2, 8], to: [6, 8] });
		spawnRoom(world, { name: 'Bank', from: [2, 7], to: [6, 8] });
		assert.deepEqual([craft.isDrowned('Ford'), craft.isDrowned('Bank')], [true, false]);
	});

	it('lays ground over every cell inside an area drawn on the map, and turns a house drawn turned to face a side', async () => {
		const { host, world, craft } = meadow();
		addNamed(world, 'Post', 1.5, 14.5);
		const { run } = gamemaster(host, craft, 'Post');
		assert.equal((await run('spawn(Sand, as=Beach, svg="<polygon points=\'2,2 8,2 2,8\'/>")')).status, 'ok');
		const def = (x:number, z:number):string | undefined => world.terrain.tileAtWorld(x, z)?.def;
		assert.deepEqual([def(3.5, 3.5), def(4.5, 4.5), def(6.5, 6.5)], ['sand', 'sand', 'grass']);
		const made = await run('spawn(House, as=Hut, svg="<rect x=\'7\' y=\'11\' width=\'4\' height=\'3\' transform=\'rotate(30 9 12.5)\'/>")');
		assert.equal(showNamingText(made.reason ?? ''), 'made Hut (turned to face south: a house faces north, south, east or west)');
	});

	it('leaves a room of the scene that is all under water out of sight', () => {
		const { world, host, craft } = meadow();
		spawnRoom(world, { name: 'Ford', from: [2, 8], to: [6, 8] });
		spawnRoom(world, { name: 'Bank', from: [2, 7], to: [6, 8] });
		const viewer = gamemaster(host, craft).director.gamemaster('Gamemaster');
		const spot = new GameObject('Spot', 'Spot');
		world.add(spot);
		const seen = lookWorld(spot, '', host, undefined, viewer).objects.map((o) => o.id);
		assert.deepEqual([seen.includes('Ford'), seen.includes('Bank')], [false, true]);
	});

	it('spawns lights two a step at most, apart, and nothing in the way through a gate', async () => {
		const { host, world, craft } = meadow();
		const { run } = gamemaster(host, craft);
		addNamed(world, 'Post', 8, 4.5);
		const heap = await run('spawn(Torch, count=6, formation=scatter, from=Post)');
		const torches = [1, 2, 3, 4, 5, 6].flatMap((n) => findObject(world, `Torch${n}`) ?? []).map((go) => go.transform.position);
		assert.equal(heap.status, 'ok', showNamingText(heap.reason ?? ''));
		assert.match(showNamingText(heap.reason ?? ''), /of 6 placed, at most 2 a step/);
		assert.ok(torches.length >= 1 && torches.length <= 2, `${torches.length} torches`);
		assert.ok(torches.length < 2 || Math.hypot(torches[0]!.x - torches[1]!.x, torches[0]!.z - torches[1]!.z) >= 6);
		craft.spawn('Wall', 'Wall1', { point: [4.5, 11.5], asked: { path: [[1.5, 11.5], [7.5, 11.5]] } });
		craft.spawn('Gate', 'Gate1', { point: [4.5, 11.5], asked: {} });
		for (const where of ['against=[Gate1, south]', 'by=Gate1, toward=north', 'from=Gate1']) {
			const made = await run(`spawn(Brazier, as=Bowl, ${where})`);
			assert.equal(made.status, 'ok', `${where}: ${showNamingText(made.reason ?? '')}`);
			const { x, z } = findObject(world, String(made.value))!.transform.position;
			assert.ok(Math.abs(x - 4.5) >= 0.5 || Math.abs(z - 11.5) >= 2.5, `${where}: in the gate's way at ${x}, ${z}`);
			await run(`remove(${String(made.value)})`);
		}
	});

	it('puts the map back as it stood at a commit, taking back what was made since, the newest first', async () => {
		const { host, world, craft } = meadow();
		addNamed(world, 'Tower', 8.5, 12.5);
		const { director, run } = gamemaster(host, craft, 'Tower');
		const building = director.getWorldbuilding()!;
		assert.equal((await run('spawn(Chest, as=Box, from=Tower, toward=west, distance=3)')).status, 'ok');
		director.tick(0.1);
		assert.equal((await run('spawn(Chest, as=Crate, from=Tower, toward=east, distance=3) ; remove(Box)')).status, 'ok');
		director.tick(0.1);
		assert.deepEqual(building.getHistory(), ['1: made Box', '2: made Crate, took away Box']);
		assert.ok(building.resetTo(1).ok);
		world.step(0.02);
		assert.ok(findObject(world, 'Box'), 'taken out since, put back');
		assert.equal(findObject(world, 'Crate'), undefined, 'made since, taken back');
	});

	it('gives the grass back on undo where a road crossed ground laid by hand that was taken away since', async () => {
		const { host, world, craft } = meadow();
		addNamed(world, 'Player', 8.5, 20.5);
		const { director, run } = gamemaster(host, craft, 'Player', DEMO_LAND);
		const building = director.getWorldbuilding()!;
		const around = { min: [4, 10], max: [18, 30] };
		const defs = ():string[] => tilesIn(around).map((at) => world.terrain.tileAt(at)?.def ?? 'grass');
		building.markUndo();
		assert.equal((await run('spawn(Sand, as=Beach, width=5, depth=5, from=Player, toward=east, distance=3)')).status, 'ok');
		assert.equal((await run('lay(road, Player.north6_east3, Player.south6_east3)')).status, 'ok');
		assert.ok(defs().includes('sand') && defs().includes(PAVING.def));
		assert.equal((await run('remove(Beach)')).status, 'ok');
		assert.deepEqual(uniq(defs()).sort(), [PAVING.def, 'grass'], 'the road stands');
		building.undo();
		assert.deepEqual(uniq(defs()), ['grass']);
	});

	it('keeps ground laid by hand and the plan\'s roads apart, in whatever order each comes and goes', () => {
		const LINES = { road: [[8.5, 1.5], [8.5, 14.5]], lane: [[1.5, 4.5], [14.5, 4.5]] };
		const orders = [['Beach', 'road', 'Beach', 'road'], ['road', 'Beach', 'road', 'Beach'], ['road', 'Beach', 'Beach', 'road'], ['Beach', 'road', 'lane', 'road', 'Beach', 'lane'], ['road', 'Fence', 'road', 'Fence']];
		for (const order of orders) {
			const { world, craft } = meadow();
			const defs = ():string[] => tilesIn({ min: [0, 0], max: [15, 15] }).map((at) => world.terrain.tileAt(at)!.def);
			const before = defs();
			const standing = new Set<string>();
			/** A road drawn, or ground laid; taken away where it stands. */
			const turn = (id:string):void => {
				const stands = standing.delete(id);
				if (!stands) {
					standing.add(id);
				}
				if (id in LINES) {
					const plan = new LandPlan(DEMO_LAND);
					Object.entries(LINES).filter(([name]) => standing.has(name)).forEach(([from, points]) => plan.line({ kind: 'road', from, to: 'South', points }));
					craft.land({ min: [0, 0], max: [15, 15] }, plan);
				}
				else {
					const made = stands ? craft.remove(id) : id === 'Fence'
						? craft.spawn('Fence', id, { point: [8.5, 12.5], asked: { path: [[3.5, 12.5], [13.5, 12.5]] } }, 0)
						: craft.spawn('Sand', id, { point: [8.5, 4.5], asked: {} }, 0, { width: 5, depth: 5 });
					assert.ok(made.ok);
				}
			};
			order.forEach(turn);
			assert.deepEqual(defs(), before, order.join(', '));
		}
	});

	it('puts each piece back in its own place on undo, under what was laid or built over it since', () => {
		const { world, craft } = meadow();
		const defAt = (tx:number, tz:number):string => world.terrain.tileAt({ tx, tz })!.def;
		const made = (one:Made):Made => {
			assert.ok(one.ok);
			return one;
		};
		made(craft.spawn('Sand', 'Beach', { point: [4.5, 4.5], asked: {} }, 0, { width: 5, depth: 5 }));
		made(craft.spawn('Pond', 'Pool', { point: [6.5, 4.5], asked: {} }, 0, { width: 3, depth: 3 }));
		made(craft.spawn('Wall', 'Bar', { point: [3.5, 4.5], asked: { path: [[3.5, 1.5], [3.5, 7.5]] } }));
		const drawing = ():string[] => [defAt(2, 4), defAt(3, 4), defAt(6, 4)];
		assert.deepEqual(drawing(), ['sand', 'wall', 'water']);
		const away = made(craft.remove('Beach'));
		assert.deepEqual(drawing(), ['grass', 'wall', 'water']);
		away.undo!();
		assert.deepEqual(drawing(), ['sand', 'wall', 'water'], 'under the wall and the pond');
		const opened = made(craft.remove('Bar'));
		assert.equal(defAt(3, 4), 'sand');
		opened.undo!();
		made(craft.dig({ id: 'Yard', width: 1, depth: 1, at: { point: [2.5, 3.5], asked: {} } }));
		made(craft.remove('Beach'));
		made(craft.remove('Yard'));
		assert.equal(defAt(2, 3), 'grass', 'a place dug in a beach that is gone leaves no sand');
	});

	it('leads a way out of a house by its door, and lays none inside it', async () => {
		const { host, world, craft } = meadow();
		addNamed(world, 'Tower', 8.5, 20.5);
		const { director, run } = gamemaster(host, craft, 'Tower', DEMO_LAND);
		assert.equal((await run('spawn(House, as=Hut, width=6, depth=6, from=Tower, facing=south)')).status, 'ok');
		const door = findObject(world, 'HutDoor')!.transform.position;
		addNamed(world, 'Guest', door.x, door.z - 2);
		addNamed(world, 'Far', door.x + 14, door.z);
		assert.equal((await run('spawn(Paving, through=[Guest, Far])')).status, 'ok');
		const [[x, z]] = director.getWorldbuilding()!.journal.at(-1)!.path as number[][];
		assert.ok(Math.hypot(x! - door.x, z! - door.z) < 1.5, `starts at ${x}, ${z}, the door at ${door.x}, ${door.z}`);
		assert.match(showNamingText((await run('spawn(Paving, through=[Guest, Hut])')).reason ?? ''), /Guest is in Hut: a way runs from one place to another, not inside one/);
	});

	it('keeps the wall round a town whole where its houses open a way out to the map', () => {
		const { world, craft } = meadow();
		const plan = new LandPlan(DEMO_LAND);
		const [site] = plan.nearestSites([40, 40], 1);
		const area = plan.areaOf(plan.zone({ name: 'Oakham', kind: 'town', size: 'small', at: site!.id, border: Border.Wall }));
		const walls = ():number => tilesIn(area).filter((at) => world.terrain.tileAt(at)?.def === 'wall').length;
		craft.land(area, plan);
		const first = walls();
		assert.ok(first > 0);
		craft.land(area, plan);
		assert.equal(walls(), first);
		const bare = meadow();
		bare.craft.land(area, Object.assign(plan, { lots: () => [] }));
		assert.equal(first, tilesIn(area).filter((at) => bare.world.terrain.tileAt(at)?.def === 'wall').length, 'as with no house');
	});

	it('shows a road of the plan over ground laid on it since, as a footbridge where that is water', () => {
		const { world, craft } = meadow();
		const defAt = (tz:number):string => world.terrain.tileAt({ tx: 8, tz })!.def;
		const plan = new LandPlan(DEMO_LAND);
		plan.line({ kind: 'road', from: 'North', to: 'South', points: [[8.5, 1.5], [8.5, 14.5]] });
		craft.land({ min: [0, 0], max: [15, 15] }, plan);
		assert.ok(craft.spawn('Sand', 'Beach', { point: [8.5, 4.5], asked: {} }, 0, { width: 5, depth: 3 }).ok);
		assert.ok(craft.spawn('Pond', 'Pool', { point: [8.5, 12.5], asked: {} }, 0, { width: 5, depth: 3 }).ok);
		assert.deepEqual([defAt(4), defAt(8), defAt(12)], [PAVING.def, 'bridge', 'bridge']);
		assert.ok(craft.remove('Pool').ok);
		assert.equal(defAt(12), PAVING.def);
	});

	it('builds a kind\'s plan with the rooms asked for, each a place by its name, furnished anew or cleared, and a shell then its rooms', async () => {
		const { host, world, craft } = meadow();
		addNamed(world, 'Tower', 8.5, 12.5);
		const { director, run: enact } = gamemaster(host, craft, 'Tower');
		const run = async (text:string):Promise<string> => {
			const made = await enact(text);
			return `${made.status}: ${showNamingText(made.reason ?? '')}`;
		};
		const terrain = world.terrain;
		const doors = (house:string):number => terrain.chunks.flatMap((c) => c.entities).filter((e) => e.def === 'door' && e.name?.startsWith(`${house}Door`)).length;
		const roomOf = (prop:string):string | undefined => terrain.plan.props.filter((p) => p.prop === prop).map((p) => terrain.roomAt(terrain.tileCoordAt(p.x, p.z))?.name).find(Boolean);
		assert.equal(await run('spawn(Cottage, as=Hut, from=Tower, toward=south, distance=12, rooms=3, facing=south)'), 'ok: made Hut (rooms HutHall, HutKitchen and HutBedroom)');
		assert.ok(doors('Hut') >= 3, 'its entry and a door into each wing');
		assert.equal(roomOf('bed'), 'HutBedroom', 'each room furnished as its plan names it');
		assert.equal(await run('spawn(Chest, as=Box, in=HutHall)'), 'ok: made Box');
		const box = findObject(world, 'Box')!.transform.position;
		assert.equal(terrain.roomAt(terrain.tileCoordAt(box.x, box.z))?.name, 'HutHall', 'put in a room by its name');
		director.getWorldbuilding()!.markUndo();
		assert.equal(await run('clear(HutBedroom)'), 'ok: ');
		assert.equal(roomOf('bed'), undefined);
		director.getWorldbuilding()!.undo();
		assert.equal(roomOf('bed'), 'HutBedroom');
		assert.match(await run('furnish(Barn)'), /^failed: Barn is no house or room/);
		assert.equal(await run('spawn(Keep, as=Hold, from=Tower, toward=south, distance=34, part=outside)'), 'ok: made Hold');
		assert.ok(terrain.chunks.some((c) => c.tiles.some((t) => t.wall?.look === 'stone')), 'a keep\'s walls are stone');
		assert.match(await run('spawn(Keep, in=Hold, part=inside)'), /^ok: made Hold \(rooms HoldHall, HoldThroneRoom, HoldBedroom, HoldArmory, HoldTower, HoldTower2, HoldTower3 and HoldTower4\)$/);
		assert.ok(doors('Hold') > 1 && craft.getGroundPlace('HoldThroneRoom'));
		assert.match(await run('spawn(Cottage, in=Hut, part=inside)'), /part=inside builds the rooms of a house built with part=outside/);
	});

	it('builds no house in a house, but resizes one where it stands, roofed over every floor, and as it was on undo', async () => {
		const { host, world, craft } = meadow();
		addNamed(world, 'Tower', 8.5, 12.5);
		const { director, run } = gamemaster(host, craft, 'Tower');
		const reason = async (text:string):Promise<string> => showNamingText((await run(text)).reason ?? '');
		await run('spawn(House, as=Hut, width=4, depth=6, from=Tower, toward=south, distance=12)');
		const isRoofed = ({ x, z }:{ x:number; z:number }):boolean => world.objects.some((go) => go.getComponent(Interior)?.wings.some((wing) => inBounds(wing, x, z)));
		const isFloor = (at:TileCoord):boolean => world.terrain.tileAt(at)?.def === 'plank' && !world.terrain.entitiesAt(at).some((e) => e.def === 'door');
		const unroofed = ():TileCoord[] => tilesIn({ min: [-16, 0], max: [47, 47] }).filter((at) => isFloor(at) && !isRoofed(world.terrain.tileCenter(at)));
		const bounds = (house:string) => findObject(world, house)?.getComponent(Interior)?.bounds;
		const size = (house:string):number[] => [bounds(house)!.maxX - bounds(house)!.minX, bounds(house)!.maxZ - bounds(house)!.minZ];
		assert.equal(await reason('spawn(House, as=Shed, in=Hut)'), 'House: a House can\'t stand in Hut: resize Hut instead, with move(Hut, width=, depth=) in paces (change in=)');
		assert.equal(findObject(world, 'ShedDoor'), undefined);
		const was = size('Hut');
		director.getWorldbuilding()!.markUndo();
		assert.equal(await reason('move(Hut, width=8, depth=6)'), '');
		assert.ok(size('Hut')[0]! > was[0]! + 3 && Math.abs(size('Hut')[1]! - was[1]!) < 1e-6, `${String(was)} to ${String(size('Hut'))}`);
		assert.ok(findObject(world, 'HutDoor'), 'the same name');
		assert.deepEqual(unroofed(), [], 'roofed over every floor cell');
		director.getWorldbuilding()!.undo();
		assert.deepEqual(size('Hut'), was);
		assert.deepEqual(unroofed(), []);
	});

	it('slides a house resized too close to another, or refuses it', async () => {
		const { host, world, craft } = meadow();
		addNamed(world, 'Tower', 8.5, 12.5);
		const { run } = gamemaster(host, craft, 'Tower');
		await run('spawn(House, as=Hut, width=4, depth=6, from=Tower, toward=south, distance=12)\nspawn(House, as=Barn, width=4, depth=6, from=Hut, toward=east, distance=10)');
		const bounds = (house:string) => findObject(world, house)!.getComponent(Interior)!.bounds;
		const grown = await run('move(Hut, width=12, depth=6)');
		assert.equal(grown.status, 'ok', showNamingText(grown.reason ?? ''));
		assert.ok(bounds('Barn').minX - bounds('Hut').maxX >= 5, `${bounds('Hut').maxX} to ${bounds('Barn').minX}`);
	});

	it('makes an item like one it puts down, held as that one is, and takes it away with a step chained to it that fails and at the game\'s end', async () => {
		const { world, host } = meadow();
		const craft = new DemoWorldbuilding(host, ['shaman_staff']);
		const { director, run } = gamemaster(host, craft);
		const staff = 'item(CursedStaff, like=ShamanStaff) {\n\teffect(receive) {\n\t\twait(1)\n\t}\n}';
		assert.equal(showNamingText((await run('item(BrassKey, like=ShamanStaff) {\n\teffect(receive) {\n\t\twait(1)\n\t}\n}')).reason ?? ''), 'there is a BrassKey already: leave like= out to give it effects');
		assert.equal((await run(`${staff} && spawn(CursedStaff, from=Tower)`)).status, 'failed', 'no Tower to put it by');
		assert.deepEqual([ITEM_DEFS.cursed_staff, craft.getKinds().CursedStaff], [undefined, undefined], 'taken back');
		addNamed(world, 'Tower', 4.5, 4.5);
		director.getWorldbuilding()!.markUndo();
		const made = await run(`${staff} && spawn(CursedStaff, from=Tower, as=Staff1)`);
		assert.equal(made.status, 'ok', showNamingText(made.reason ?? ''));
		assert.deepEqual([ITEM_DEFS.cursed_staff?.name, ITEM_DEFS.cursed_staff?.like, heldMesh('cursed_staff')], ['Cursed staff', 'shaman_staff', 'ShamanStaff']);
		assert.equal(findObject(world, 'Staff1')?.getComponent(Item)?.defID, 'cursed_staff');
		director.getWorldbuilding()!.undo();
		assert.deepEqual([ITEM_DEFS.cursed_staff, craft.getKinds().CursedStaff], [undefined, undefined], 'the game takes it back');
		assert.equal((await run(staff)).status, 'ok');
		forgetMadeDefs();
		assert.equal(ITEM_DEFS.cursed_staff, undefined, 'the next game knows only the game\'s own');
	});
});

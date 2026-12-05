import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { On, type GridKind } from './land-types.js';
import { LandPlan } from './LandPlan.js';
import { SiteLattice } from './SiteLattice.js';

const TOWN:GridKind = { layout: 'grid', street: 2, block: [3, 2], lot: [6, 8] };

/** A plan with a town on the site nearest the middle and a forest on the one east of it. */
function village(seed = 1, warp?:number):{ plan:LandPlan; town:number; forest:number } {
	const plan = new LandPlan({ seed, warp, kinds: { town: TOWN } });
	const town = plan.nearestSites([0, 0], 1)[0].id;
	const forest = plan.getSite(town).neighbors.east;
	plan.zone({ name: 'Oakham', kind: 'town', size: 'medium', at: town });
	plan.zone({ name: 'Greenwood', kind: 'forest', size: 'large', at: forest });
	return { plan, town, forest };
}

/** Every sample of `plan` from -range to range paces, a step apart. */
function sweep(plan:LandPlan, range = 128, step = 1):string[] {
	const samples:string[] = [];
	for (let y = -range; y < range; y += step) {
		for (let x = -range; x < range; x += step) {
			samples.push(JSON.stringify(plan.at([x, y])));
		}
	}
	return samples;
}

describe('LandPlan', () => {
	it('lays out the same land for the same seed and zones, and other land for another seed', () => {
		const a = sweep(village(1).plan, 128, 3);
		assert.deepEqual(a, sweep(village(1).plan, 128, 3));
		const other = sweep(village(2).plan, 128, 3);
		assert.ok(a.filter((sample, k) => sample !== other[k]).length > a.length / 4);
	});

	it('grows a zone to its size in cells from its site, and holds the site', () => {
		const plan = new LandPlan({ pitch: 8 });
		const [first] = plan.nearestSites([0, 0], 1);
		for (const [size, cells] of [[2048, 32], [6144, 96], ['large', 256]] as const) {
			const zone = plan.zone({ name: 'Moor', kind: 'moor', size, at: first.id });
			assert.equal(zone.cells.length, cells);
			assert.equal(new Set(zone.cells).size, cells);
		}
		assert.equal(plan.at(first.point).zone, 'Moor');
		assert.equal(plan.at([4000, 4000]).kind, 'wild');
	});

	it('replaces a zone of the same name, giving its old cells back', () => {
		const { plan, town } = village();
		const west = plan.getSite(town).neighbors.west;
		plan.zone({ name: 'Oakham', kind: 'town', size: 'small', at: west });
		assert.deepEqual(plan.zones.map((zone) => zone.name), ['Greenwood', 'Oakham']);
		assert.equal(plan.getZone('Oakham')!.cells.length, 8);
		assert.equal(plan.at(plan.getSite(town).point).zone, undefined);
		assert.equal(plan.at(plan.getSite(west).point).zone, 'Oakham');
	});

	it('never moves a zone when another grows beside it, nor shares a cell', () => {
		const plan = new LandPlan({ seed: 5 });
		const [a] = plan.nearestSites([0, 0], 1);
		const b = plan.getSite(plan.getSite(a.id).neighbors.east).neighbors.east;
		const c = plan.getSite(b).neighbors.south;
		const first = [...plan.zone({ name: 'Lake', kind: 'lake', size: 'large', at: a.id }).cells];
		const second = plan.zone({ name: 'Farms', kind: 'farm', size: 'large', at: [b, c] }).cells;
		assert.ok(second.some((cell) => Object.values(new SiteLattice(16, 5).sidesOf(cell)).some((side) => first.includes(side))));
		assert.deepEqual(plan.getZone('Lake')!.cells, first);
		assert.ok(second.length > 0 && second.every((cell) => !first.includes(cell)));
		const lakeSamples = sweep(plan, 96, 4).filter((sample) => sample.includes('"Lake"'));
		plan.zone({ name: 'Hills', kind: 'hills', size: 'large', at: plan.getSite(a.id).neighbors.south });
		assert.deepEqual(sweep(plan, 96, 4).filter((sample) => sample.includes('"Lake"')), lakeSamples);
	});

	it('raises land by its kind\'s elevation, a district on top of its zone, and leaves the wild at 0', () => {
		const plan = new LandPlan({ kinds: { plateau: { elevation: 2 }, town: { ...TOWN, elevation: 1 } } });
		const [site] = plan.nearestSites([0, 0], 1);
		plan.zone({ name: 'Highmoor', kind: 'plateau', size: 'large', at: site.id });
		assert.equal(plan.at(site.point).height, 2);
		plan.zone({ name: 'Oakham', kind: 'town', size: 'small', in: 'Highmoor' });
		const town = sweep(plan, 96, 2).map((sample) => JSON.parse(sample) as { zone?:string; height:number; lot?:string });
		assert.ok(town.some((sample) => sample.zone === 'Oakham' && sample.lot !== undefined));
		const heights:Record<string, number> = { Oakham: 3, Highmoor: 2 };
		assert.ok(town.every((sample) => sample.height === (sample.zone === undefined ? 0 : heights[sample.zone])));
	});

	it('raises a peak kind a level a ring of cells in from its edge, up to its elevation, and sinks a negative one', () => {
		const plan = new LandPlan({ kinds: { hill: { elevation: 3, rise: 'peak' }, hollow: { elevation: -2, rise: 'peak' }, plateau: { elevation: 3 } } });
		const [site] = plan.nearestSites([0, 0], 1);
		const east = plan.getSite(plan.getSite(plan.getSite(site.id).neighbors.east).neighbors.east);
		const cells = new SiteLattice(16, 0);
		/** Each cell of `zone` with its ring: 0 beside a cell outside it, each further in one more. */
		const rings = (zone:string):Map<number, number> => {
			const held = new Set(plan.getZone(zone)!.cells);
			const ring = new Map<number, number>();
			let edge = [...held].filter((cell) => Object.values(cells.sidesOf(cell)).some((side) => !held.has(side)));
			for (let k = 0; edge.length > 0; k++) {
				edge.forEach((cell) => ring.set(cell, k));
				edge = [...held].filter((cell) => !ring.has(cell) && Object.values(cells.sidesOf(cell)).some((side) => ring.has(side)));
			}
			return ring;
		};
		const heightsOf = (zone:string):Map<number, number> => new Map(sweep(plan, 160, 2).map((s) => JSON.parse(s) as { zone?:string; cell:number; height:number }).filter((s) => s.zone === zone).map((s) => [s.cell, s.height]));
		plan.zone({ name: 'Knoll', kind: 'hill', size: 'large', at: site.id });
		const hill = rings('Knoll');
		assert.ok(Math.max(...hill.values()) >= 3, 'rings enough to reach the cap');
		for (const [cell, height] of heightsOf('Knoll')) {
			assert.equal(height, Math.min(3, hill.get(cell)! + 1), `cell ${cell}`);
		}
		plan.zone({ name: 'Dell', kind: 'hollow', size: 'medium', at: east.id });
		const dell = rings('Dell');
		const dellHeights = heightsOf('Dell');
		assert.ok(dellHeights.size > 0);
		for (const [cell, height] of dellHeights) {
			assert.equal(height, -Math.min(2, dell.get(cell)! + 1), `cell ${cell}`);
		}
		plan.zone({ name: 'Knoll', kind: 'plateau', size: 'large', at: site.id });
		assert.ok([...heightsOf('Knoll').values()].every((height) => height === 3), 'flat by default');
	});

	it('grows a tiny zone of one cell, a peak of it one level', () => {
		const plan = new LandPlan({ kinds: { hill: { elevation: 2, rise: 'peak' } } });
		assert.deepEqual(plan.sizes, ['tiny', 'small', 'medium', 'large']);
		assert.equal(plan.getSize('tiny'), 256);
		const [site] = plan.nearestSites([0, 0], 1);
		assert.equal(plan.zone({ name: 'Knoll', kind: 'hill', size: 'tiny', at: site.id }).cells.length, 1);
		assert.equal(plan.at(site.point).height, 1);
		assert.equal(new LandPlan({ pitch: 8 }).getSize('tiny'), 64);
	});

	it('grows a zone from the cell holding each of its points, beside its sites, and runs roads from the sites nearest them', () => {
		const plan = new LandPlan({ kinds: { hill: { elevation: 2, rise: 'peak' } } });
		const [site] = plan.nearestSites([0, 0], 1);
		// Halfway to the next site, far from either site's cell.
		const point:[number, number] = [site.point[0] + 32.6, site.point[1] - 0.4];
		const knoll = plan.zone({ name: 'Knoll', kind: 'hill', size: 'tiny', points: [point] });
		assert.equal(knoll.cells.length, 1);
		assert.equal(plan.at(point).zone, 'Knoll');
		assert.equal(plan.at(site.point).zone, undefined);
		assert.deepEqual(plan.sitesOf(knoll), [plan.nearestSites(point, 1)[0].id]);
		plan.zone({ name: 'Knoll', kind: 'hill', size: 'small', at: site.id, points: [point] });
		assert.deepEqual([plan.at(point).zone, plan.at(site.point).zone], ['Knoll', 'Knoll']);
	});

	it('ends a hemmed zone small, and empty when its site is taken', () => {
		const { plan, town } = village();
		assert.equal(plan.zone({ name: 'Mill', kind: 'farm', size: 'large', at: town }).cells.length, 0);
	});

	it('grows a district only inside its parent, and takes it away with the parent', () => {
		const { plan, town } = village();
		const parent = plan.getZone('Oakham')!.cells;
		const market = plan.zone({ name: 'Market', kind: 'market', size: 1024, in: 'Oakham' });
		const temple = plan.zone({ name: 'Temple', kind: 'temple', size: 1024, in: 'Oakham' });
		for (const district of [market, temple]) {
			assert.equal(district.cells.length, 4);
			assert.ok(district.cells.every((cell) => parent.includes(cell)));
		}
		assert.ok(temple.cells.every((cell) => !market.cells.includes(cell)));
		assert.equal(plan.at(plan.getSite(town).point).zone, 'Market');
		plan.zone({ name: 'Oakham', kind: 'town', size: 'medium', at: town });
		assert.deepEqual(plan.zones.map((zone) => zone.name).sort(), ['Greenwood', 'Oakham']);
		assert.throws(() => plan.zone({ name: 'Oakham', kind: 'town', size: 'small', in: 'Oakham' }), /cannot be a district of itself/);
		assert.throws(() => plan.zone({ name: 'Mill', kind: 'farm', size: 'small', in: 'Nowhere' }), /no zone Nowhere/);
	});

	for (const warp of [0, 4]) {
		it(`has a lot exactly where every pace of its edge is in the zone, and so every pace within (warp ${warp})`, () => {
			const { plan, town } = village(3, warp);
			const [ax, ay] = plan.getSite(town).point;
			const start = (index:number, k:0 | 1):number => {
				const block = Math.floor(index / TOWN.block[k]);
				return block * (TOWN.block[k] * TOWN.lot[k] + TOWN.street) + TOWN.street + (index - block * TOWN.block[k]) * TOWN.lot[k];
			};
			const isTown = (x:number, y:number):boolean => plan.at([x, y]).zone === 'Oakham';
			const [w, h] = TOWN.lot;
			const names = new Set<string>();
			let missing = 0;
			let atEdge = 0;
			for (let row = -8; row < 8; row++) {
				for (let col = -10; col < 10; col++) {
					const [x, y] = [ax + start(col, 0), ay + start(row, 1)];
					let isEdgeInside = true;
					for (let j = 0; j < h; j++) {
						for (let i = 0; i < w; i++) {
							isEdgeInside &&= !(i === 0 || j === 0 || i === w - 1 || j === h - 1) || isTown(x + i, y + j);
						}
					}
					const lot = plan.at([x + 1, y + 1]).lot;
					assert.equal(lot !== undefined, isEdgeInside, `${col},${row}`);
					if (lot) {
						assert.ok(!names.has(lot));
						names.add(lot);
						for (let j = 0; j < h; j++) {
							for (let i = 0; i < w; i++) {
								const sample = plan.at([x + i, y + j]);
								assert.equal(sample.zone, 'Oakham', `${col},${row} pace ${i},${j}`);
								assert.equal(sample.lot, lot, `${col},${row} pace ${i},${j}`);
							}
						}
						if (((col % TOWN.block[0]) + TOWN.block[0]) % TOWN.block[0] === 0) {
							assert.equal(plan.at([x - 1, y + 1]).on, On.Road);
						}
						atEdge += Number(!(isTown(x + w, y) && isTown(x, y + h) && isTown(x + w, y + h)));
					}
					missing += Number(!lot && isTown(x + 1, y + 1));
				}
			}
			assert.ok(names.size > 20, `${names.size} lots`);
			assert.ok(missing > 0, 'the edge of town has places with no lot');
			assert.ok(atEdge > 0, 'a lot reaches the edge of town, the pace past it outside');
			assert.ok([...names].every((name) => /^OakhamLot\d+$/.test(name)));
		});
	}

	it('lists the nearest sites nearest first, each with its neighbors by side', () => {
		const plan = new LandPlan({ seed: 9 });
		const point = [37, -90];
		const near = plan.nearestSites(point, 12);
		const away = (p:number[]):number => (p[0] - point[0]) ** 2 + (p[1] - point[1]) ** 2;
		const all = [...plan.nearestSites([0, 0], 200)].sort((a, b) => away(a.point) - away(b.point) || a.id - b.id);
		assert.deepEqual(near.map((site) => site.id), all.slice(0, 12).map((site) => site.id));
		const [here] = near;
		const north = plan.getSite(here.neighbors.north);
		assert.ok(north.point[1] < here.point[1]);
		assert.equal(plan.getSite(north.neighbors.south).id, here.id);
		assert.deepEqual(plan.nearestSites(point, 0), []);
	});

	it('refuses a site ID that is not a whole number of 0 or more, naming it', () => {
		const plan = new LandPlan();
		for (const id of [NaN, 2.5, -1, Infinity]) {
			assert.throws(() => plan.getSite(id), new RegExp(`no site ${id};`));
			assert.throws(() => plan.zone({ name: 'Moor', kind: 'moor', size: 'small', at: [0, id] }), new RegExp(`no site ${id};`));
		}
		assert.equal(plan.zones.length, 0);
	});

	it('routes a road over the sites between its ends, round a step in height rather than over it', () => {
		const plan = new LandPlan({ seed: 1 });
		const [start] = plan.nearestSites([0, 0], 1);
		const end = plan.getSite(plan.getSite(start.neighbors.east).neighbors.east);
		const flat = plan.route([start.id], [end.id], () => 0);
		assert.deepEqual(flat, [start.id, start.neighbors.east, end.id]);
		const hill = plan.getSite(start.neighbors.east).point;
		const round = plan.route([start.id], [end.id], (point) => (point[0] === hill[0] && point[1] === hill[1] ? 5 : 0));
		assert.ok(!round.includes(start.neighbors.east));
		assert.deepEqual([round[0], round.at(-1)], [start.id, end.id]);
		const road = plan.road({ from: 'A', to: 'B', sites: round });
		assert.deepEqual(road.points, round.map((id) => plan.getSite(id).point));
		assert.deepEqual(plan.roads, [road]);
	});
});

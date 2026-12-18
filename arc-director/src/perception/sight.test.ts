import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { doingOf } from '../arc/stock-verbs.js';
import { Axes } from '../world/axes.js';
import { asMadeOut, formatSight, formatSightClauses, joinSightClauses, orderSightClauses, sightClarityAt, sightTier } from './sight.js';
import { groundAndFigure } from './ground.js';
import { basicPluralize, crowdsOf } from './stringifiers.js';
import { Grouping, type SeenObject, type Sight, type SightOpts } from './perception-types.js';
import { formatInventory } from './carrying.js';
import { sightSalience } from './salience.js';

/** Sight as a 2D `[x, z]` game words it. */
const planeSight = (sight:Sight, opts:SightOpts = {}):string => formatSight(sight, { axes: Axes.Plane, ...opts });
const planeClauses = (sight:Sight, opts:SightOpts = {}):ReturnType<typeof formatSightClauses> => formatSightClauses(sight, { axes: Axes.Plane, ...opts });

function seen(
	id:string,
	point:number[],
	extra:Partial<SeenObject> = {},
):SeenObject {
	return {
		id,
		point,
		tags: extra.tags ?? [],
		...extra,
	};
}

function person(id:string, point:number[]):SeenObject {
	return seen(id, point, {
		tags: ['character'],
		interactable: true,
		interesting: 1,
		movable: true,
	});
}

function item(id:string, point:number[], extra:Partial<SeenObject> = {}):SeenObject {
	return seen(id, point, {
		tags: ['item'],
		interactable: true,
		movable: true,
		...extra,
	});
}

function door(id:string, point:number[]):SeenObject {
	return seen(id, point, {
		tags: ['door', 'landmark'],
		interactable: true,
		movable: false,
	});
}

const HALL:Sight = {
	self: { id: 'Captain', point: [11.5, 10.5], facing: [0, -1] },
	ambient: 'A damp stone hall of the dungeon.',
	objects: [
		person('Alchemist', [11.5, 7.5]),
		person('Herbalist', [8, 10.5]),
		door('EastGate', [18, 10.5]),
		door('WestGate', [2, 10.5]),
		seen('ArmoryChest', [14, 8], { tags: ['chest', 'landmark'], interactable: true, movable: false }),
		item('LeatherGlove', [13.2, 10.5]),
		item('WorkGlove', [9.8, 10.5]),
		item('Bitterroot', [11.5, -5], { interesting: 1 }),
		item('BrassKey', [16, 6]),
		item('TorchA', [6, 8]),
		item('TorchB', [17, 13]),
		item('Lantern', [10, 14]),
		seen('CrateA', [4, 6], { tags: ['box'], movable: true }),
		seen('CrateB', [5, 6], { tags: ['box'], movable: true }),
		seen('CrateC', [4.5, 6.4], { tags: ['box'], movable: true }),
		seen('BrewHearth', [20, 2], { tags: ['landmark'], interactable: true, movable: false }),
		seen('NollCot', [22, 4], { tags: ['cot', 'landmark'], interactable: true, movable: false }),
		seen('LinaCot', [22, 8], { tags: ['cot', 'landmark'], interactable: true, movable: false }),
		item('GoldCoin', [15, 12]),
		item('ChestKey', [12.8, 12]),
		item('Broom', [3, 14]),
		item('Bucket', [7, 13]),
		item('Rag', [19, 7]),
		seen('Pillar', [11.5, 4], { tags: ['landmark'], movable: false }),
	],
};

const HALL_GOLDEN = 'A damp stone hall of the dungeon. 3 boxes 10 paces ahead to your left, Boxes. Alchemist 3 paces in front of you. Herbalist 4 paces to your left. *ArmoryChest* 4 paces ahead to your right. *BrewHearth* 10 paces ahead to your right. *EastGate* 5 paces to your right. *LinaCot* 10 paces to your right. *NollCot* 10 paces ahead to your right. *Pillar* 5 paces in front of you. *WestGate* 10 paces to your left. Bitterroot 15 paces in front of you. BrassKey 5 paces ahead to your right. Broom 10 paces to your left. Bucket 5 paces behind you to the left. ChestKey 2 paces behind you to the right. GoldCoin 4 paces behind you to the right. Lantern 4 paces behind you to the left. LeatherGlove 2 paces to your right. Rag 10 paces ahead to your right. TorchA 5 paces ahead to your left. TorchB 5 paces behind you to the right. WorkGlove 2 paces to your left.';

const GLEN:Sight = {
	self: { id: 'Forager', point: [7, 8], facing: [1, 0] },
	ambient: 'A windy river glen.',
	objects: [
		person('BridgeKeeper', [16, 9]),
		person('Angler', [16, 18]),
		person('Assistant', [13, 11]),
		item('CottageKey', [7.6, 8]),
		item('FireMushroom', [4, 5]),
		item('SilverTrout', [22, 22]),
		seen('Cottage', [6, 12], { tags: ['landmark'], interactable: true, movable: false }),
		door('CottageDoor', [6, 10.5]),
		seen('Bridge', [12, 14], { tags: ['bridge', 'landmark'], interactable: true, movable: false }),
		seen('BridgeLever', [14, 10], { tags: ['landmark'], interactable: true, movable: false }),
		seen('Falls', [20, 4], { tags: ['landmark'], movable: false }),
		seen('OakA', [2, 3], { tags: ['tree'], movable: false }),
		seen('OakB', [3, 16], { tags: ['tree'], movable: false }),
		item('ReedA', [11, 16], { tags: ['plant'] }),
		item('ReedB', [12, 17], { tags: ['plant'] }),
		item('Pebble', [8, 6]),
		item('Stick', [9, 10]),
		item('Basket', [5, 9]),
		seen('BridgeStone', [17, 8], { tags: ['landmark'], movable: false }),
		item('Net', [15, 20]),
		item('Oar', [18, 17]),
	],
};

const STREET:Sight = {
	self: { id: 'Holt', point: [4, 8], facing: [1, 0] },
	ambient: 'A busy street marketplace.',
	objects: [
		person('Potter', [16.2, 8]),
		seen('PotterStall', [16.6, 8], { tags: ['landmark'], interactable: true, movable: false }),
		person('Baker', [10, 6]),
		seen('BakerStall', [10.4, 6], { tags: ['landmark'], interactable: true, movable: false }),
		person('Weaver', [10, 10]),
		seen('WeaverStall', [10.4, 10], { tags: ['landmark'], interactable: true, movable: false }),
		person('Cutler', [16, 12]),
		seen('CutlerStall', [16.4, 12], { tags: ['landmark'], interactable: true, movable: false }),
		person('Pike', [4, 10]),
		person('Brant', [20, 6]),
		person('Cass', [20, 10]),
		door('WestGate', [0, 8]),
		door('EastGate', [24, 8]),
		item('Loaf', [10, 5.5]),
		item('Scarf', [10, 10.5]),
		item('Bowl', [18, 4]),
		item('Knife', [16, 12.5]),
		item('Apple', [11, 7]),
		item('Candle', [15, 9]),
		seen('CrateA', [7, 4], { tags: ['box'], movable: true }),
		seen('CrateB', [7.4, 4], { tags: ['box'], movable: true }),
		seen('CrateC', [7.2, 4.3], { tags: ['box'], movable: true }),
		person('VisitorA', [12, 8]),
		person('VisitorB', [14, 14]),
		person('VisitorC', [8, 14]),
	],
};

describe('basicPluralize', () => {
	it('applies a few suffix rules, otherwise appends s', () => {
		assert.equal(basicPluralize('city'), 'cities');
		assert.equal(basicPluralize('key'), 'keys');
		assert.equal(basicPluralize('cactus'), 'cacti');
		assert.equal(basicPluralize('bus'), 'buses');
		assert.equal(basicPluralize('box'), 'boxes');
		assert.equal(basicPluralize('tree'), 'trees');
		assert.equal(basicPluralize("city's"), "cities'");
		assert.equal(basicPluralize("cactus's"), "cacti's");
		assert.equal(basicPluralize("bus's"), "buses'");
		assert.equal(basicPluralize("tree's"), "trees'");
		assert.equal(basicPluralize("cities'"), "cities'");
		assert.equal(basicPluralize('city’s'), 'cities’');
	});
});

describe('sightClarityAt', () => {
	it('makes a thing out clearly to 20 paces, dimly to 35, vaguely to 50, then not at all', () => {
		assert.deepEqual([0, 20, 21, 35, 36, 50, 51].map((d) => sightTier(sightClarityAt(d))), ['clear', 'clear', 'dim', 'dim', 'vague', 'vague', 'none']);
		assert.equal(sightTier(sightClarityAt(30, { clear: 30, dim: 40, vague: 60 })), 'clear', 'a game sets its own');
	});
});

describe('formatSight', () => {
	it('hall: ids, bearings, glove leftovers, far Bitterroot without hedge', () => {
		const paragraph = planeSight(HALL);
		assert.equal(paragraph.includes('what seems to be'), false);
		assert.equal(paragraph.includes('cluster of'), false);
		assert.equal(paragraph, HALL_GOLDEN);
	});

	it('glen: people with bearing, CottageKey 1 pace, no agent crowd', () => {
		const paragraph = planeSight(GLEN);
		assert.equal(paragraph.includes('cluster of'), false);
		assert.equal(/\bagents\b/.test(paragraph), false);
		assert.equal(
			paragraph,
			'A windy river glen. Angler 15 paces ahead to your right. Assistant 5 paces ahead to your right. BridgeKeeper 10 paces in front of you. *Bridge* 10 paces ahead to your right. *BridgeLever* 5 paces in front of you. *BridgeStone* 10 paces in front of you. *Cottage* 5 paces to your right. *CottageDoor* 3 paces to your right. *Falls* 15 paces in front of you. *OakA* 5 paces behind you to the left. *OakB* 10 paces behind you to the right. Basket 2 paces behind you to the right. CottageKey 1 pace in front of you. FireMushroom 5 paces behind you to the left. Net 15 paces ahead to your right. Oar 15 paces ahead to your right. Pebble 2 paces ahead to your left. ReedA 10 paces ahead to your right. ReedB 10 paces ahead to your right. SilverTrout 20 paces ahead to your right. Stick 3 paces ahead to your right.',
		);
	});

	it('street: Potter next to PotterStall, distinct stalls, no agent crowd', () => {
		const paragraph = planeSight(STREET);
		assert.equal(paragraph.includes('Potter next to *PotterStall*'), true);
		assert.equal(paragraph.includes('cluster of'), false);
		assert.equal(/\bagents\b/.test(paragraph), false);
		assert.equal(
			paragraph,
			'A busy street marketplace. CrateC next to CrateB. Cutler next to *CutlerStall*. Weaver next to *WeaverStall*. Baker next to *BakerStall*. Potter next to *PotterStall*. Brant 15 paces in front of you. Cass 15 paces in front of you. Pike 2 paces to your right. VisitorA 10 paces in front of you. VisitorB 10 paces ahead to your right. VisitorC 5 paces ahead to your right. *EastGate* 20 paces in front of you. *WestGate* 4 paces behind you. Apple 5 paces in front of you. Bowl 15 paces in front of you. Candle 10 paces in front of you. CrateA 5 paces ahead to your left. Knife 15 paces in front of you. Loaf 5 paces ahead to your left. Scarf 5 paces ahead to your right.',
		);
	});

	it('words a crowd by the game\'s row for its tag, else the stock row, with its count, distance and direction', () => {
		const crate = (n:number, x:number):SeenObject => seen(`Crate${n}`, [x, -20], { tags: ['crate'], movable: true });
		const sight:Sight = {
			self: { id: 'Dawn', point: [0, 0], facing: [0, -1] },
			objects: [crate(1, -1), crate(2, 0), crate(3, 1), crate(4, 0)],
		};
		assert.equal(planeSight(sight, { unitName: 'm' }), '4 crates 20m in front of you, Crates.');
		assert.equal(planeSight(sight, { unitName: 'm', groupers: { crowds: crowdsOf({ crate: 'Trash ({count} things) {distance} {where}' }) } }), 'Trash (4 things) 20m in front of you.');
		assert.equal(planeSight(sight, { unitName: 'm', groupers: { crowds: crowdsOf({ tree: 'Forest' }) } }), '4 crates 20m in front of you, Crates.');
		assert.equal(planeSight(sight, { unitName: 'm', groupers: { crowds: crowdsOf({ '*': '{plural}' }) } }), 'crates.');
	});

	it('names things within near one by one and folds only the farther ones into a crowd', () => {
		const trees = (z:number):SeenObject[] => [1, 2, 3].map((n) => seen(`Oak${n}`, [n - 2, z], { tags: ['tree'], movable: false }));
		const at = (z:number):string => planeSight({ self: { id: 'Dawn', point: [0, 0], facing: [0, -1] }, objects: trees(z) }, { unitName: 'm' });
		assert.equal(at(-4).includes('3 trees'), false);
		assert.equal(at(-4).includes('Oak1'), true);
		assert.equal(at(-20), '3 trees 20m in front of you, Trees.');
	});

	it('keeps health and notes on two characters named in one clause', () => {
		const paragraph = planeSight({
			self: { id: 'Cleric', point: [0, 0], facing: [0, -1] },
			objects: [
				seen('Rosa', [0, -5], { tags: ['character'], hp: 16, maxHP: 28, note: 'ally Knight, rooted' }),
				seen('Calla', [0.5, -5.5], { tags: ['character'], hp: 40, maxHP: 40, note: 'foe Brute' }),
			],
		});
		assert.match(paragraph, /next to/);
		assert.match(paragraph, /Rosa \(16\/28 hp, ally Knight, rooted\)/);
		assert.match(paragraph, /Calla \(40\/40 hp, foe Brute\)/);
	});

	it('tells the body a bodiless mind looks from as where it looks from, details and all', () => {
		const paragraph = planeSight({
			self: { id: 'Keeper', point: [0, 0], facing: [0, -1], from: 'Player' },
			objects: [
				seen('Player', [0, 0], { tags: ['character'], note: 'dead' }),
				seen('Well', [0, -12], {}),
			],
		});
		assert.match(paragraph, /Player \(dead\) where you look from/);
		assert.doesNotMatch(paragraph, /Player \(dead\) 0/);
	});

	it('tells an always object far off, with its note', () => {
		const paragraph = planeSight({
			self: { id: 'Forager', point: [0, 0], facing: [0, -1] },
			ambient: 'A windy river glen.',
			objects: [
				seen('Bridge', [0, -60], { tags: ['bridge', 'landmark'], movable: false, note: 'raised', always: true }),
			],
		});
		assert.match(paragraph, /\*Bridge\* \(raised\) 60 paces in front of you/);
	});

	it('a limit keeps no kind past its share, the ambient line taking no slot, and cuts the rest', () => {
		const clauses = [
			{ text: 'A ruined colonnade', claimedIDs: [], ambient: true },
			...Array.from({ length: 8 }, (none, i) => ({ text: `Oak${i}`, claimedIDs: [`Oak${i}`] })),
			{ text: 'Witch', claimedIDs: ['Witch'] },
			{ text: 'Blade', claimedIDs: ['Blade'] },
			{ text: 'Healer', claimedIDs: ['Healer'] },
		];
		const { shown, cut } = orderSightClauses(clauses, undefined, 6, { of: (name) => name.replace(/\d+$/, ''), share: 0.5 });
		assert.deepEqual(shown.map((c) => c.text), ['A ruined colonnade', 'Oak0', 'Oak1', 'Oak2', 'Witch', 'Blade', 'Healer']);
		assert.equal(cut.length, 5);
	});

	it('ranks clauses by the best score of what each claims, and cuts nothing without a limit', () => {
		const clauses = [{ text: 'pebble', claimedIDs: ['Pebble'] }, { text: 'Mira and Door', claimedIDs: ['Door', 'Mira'] }];
		const { shown, cut } = orderSightClauses(clauses, new Map([['Mira', 2], ['Pebble', 1]]));
		assert.deepEqual(shown.map((c) => c.text), ['Mira and Door', 'pebble']);
		assert.equal(cut.length, 0);
	});

	it('appends hp and a nearby-threat note on leftover people', () => {
		const paragraph = planeSight({
			self: { id: 'Dawn', point: [0, 0], facing: [0, -1] },
			objects: [
				seen('Healer', [0, -3], {
					tags: ['character'],
					interactable: true,
					interesting: 1,
					movable: true,
					hp: 4,
					maxHP: 12,
					note: 'Blade 3m away',
				}),
			],
		}, { unitName: 'm', groups: [] });
		assert.equal(paragraph, 'Healer (4/12 hp, Blade 3m away) 3m in front of you.');
	});

	it('sticks a 1-char unit to the number and keeps bearing as a heading', () => {
		const paragraph = planeSight({
			self: { id: 'Assistant', point: [0, 0], facing: [0, -1] },
			objects: [person('Player', [-4, 0])],
		}, { unitName: 'm', groups: [] });
		assert.equal(paragraph, 'Player 4m to your left.');
	});

	it('keeps a space before a long unit', () => {
		const paragraph = planeSight({
			self: { id: 'Assistant', point: [0, 0], facing: [0, -1] },
			objects: [seen('Table', [0, -4], { tags: ['landmark'], movable: false })],
		}, { groups: [] });
		assert.equal(paragraph, '*Table* 4 paces in front of you.');
	});

	it('pluralizes foot and can count leftovers', () => {
		const paragraph = planeSight({
			self: { id: 'Assistant', point: [0, 0], facing: [0, -1] },
			objects: [seen('tree', [0, 20], { tags: ['plant'], count: 3 })],
		}, { unitName: 'foot', groups: [] });
		assert.equal(paragraph, '3 trees 20 feet behind you.');
	});

	it('PascalCases an interactable leftover', () => {
		const paragraph = planeSight({
			self: { id: 'Watcher', point: [0, 0] },
			ambient: 'damp stone hall',
			objects: [
				seen('EastGate', [8, 0], {
					tags: ['door', 'landmark'],
					movable: false,
					interactable: true,
				}),
			],
		});
		assert.equal(paragraph.includes('EastGate'), true);
	});

	it('nests worn boots under a cat on a table, in the game\'s own words for on', () => {
		const paragraph = planeSight({
			self: { id: 'Watcher', point: [0, 0] },
			ambient: 'a dusty room',
			objects: [
				seen('WoodenTable', [2, 0], {
					tags: ['table', 'furniture'],
					movable: false,
				}),
				seen('Cat', [2, 0.1], {
					tags: ['character'],
					movable: true,
					attachedTo: 'WoodenTable',
					attachMode: 'on',
				}),
				seen('Boots', [2, 0.1], {
					tags: ['item'],
					movable: true,
					attachedTo: 'Cat',
					attachMode: 'worn',
				}),
				seen('Carpet', [4, 2], {
					tags: ['item'],
					movable: true,
				}),
			],
		}, {
			clusterFactor: 0,
			relations: { on: '{ground} with {figure} on it' },
		});
		assert.match(paragraph, /\*WoodenTable\* with Cat\b.* on it/);
		assert.equal(paragraph.includes('wearing'), true);
		assert.equal(paragraph.includes('*WoodenTable*'), true);
		assert.equal(paragraph.includes('Carpet'), true);
		assert.equal(paragraph.includes('Boots 1 pace'), false);
	});

	it('words a relation and a detail of the game\'s own: riding, and a rank told before what it carries', () => {
		const paragraph = planeSight({
			self: { id: 'Watcher', point: [0, 0] },
			objects: [
				seen('Horse', [2, 0], { tags: ['character'], movable: true }),
				seen('Rider', [2, 0.1], { tags: ['character'], movable: true, attachedTo: 'Horse', attachMode: 'riding', carrying: [{ id: 'Sword', type: 'Sword' }] }),
			],
		}, { groups: [Grouping.Attached], relations: { riding: '{figure} riding {ground}' }, details: { rank: { words: (o) => (o.id === 'Rider' ? 'captain' : undefined) } } });
		assert.match(paragraph, /Rider \(captain, carrying: Sword\) riding Horse/);
	});

	it('picks the unmovable as ground', () => {
		const oak = seen('OldOak', [0, -5], {
			tags: ['landmark'],
			movable: false,
		});
		const merchant = seen('Merchant', [0, -4], {
			tags: ['character'],
			movable: true,
		});
		const { ground, figure } = groundAndFigure(oak, merchant, (o) => hypot(o.point, [0, 0]));
		assert.equal(ground.id, 'OldOak');
		assert.equal(figure.id, 'Merchant');
	});

	it('crowds a shared tag with basicPluralize', () => {
		const boxes = ['A', 'B', 'C'].map((id, i) => seen(`Box${id}`, [i, -20], {
			tags: ['box'],
			movable: true,
		}));
		const paragraph = planeSight({
			self: { id: 'Watcher', point: [0, 0] },
			ambient: 'green grass as far as the eye can see',
			objects: boxes,
		}, { clusterFactor: 0 });
		assert.equal(paragraph.includes('boxes'), true);
		assert.equal(paragraph.includes('cluster of'), false);
	});

	it('uses a host pluralize for crowd labels', () => {
		const herd = ['A', 'B', 'C'].map((id, i) => seen(`Sheep${id}`, [i, -20], {
			tags: ['sheep'],
			movable: true,
		}));
		const paragraph = planeSight({
			self: { id: 'Watcher', point: [0, 0] },
			ambient: 'green grass as far as the eye can see',
			objects: herd,
		}, {
			clusterFactor: 0,
			pluralize: (word) => word === 'sheep' ? 'sheep' : basicPluralize(word),
		});
		assert.equal(paragraph.includes('sheep'), true);
		assert.equal(paragraph.includes('sheeps'), false);
		assert.equal(paragraph.includes('cluster of'), false);
	});

	it('names everyone on one ground in one clause, keeping the ground\'s note', () => {
		const on = { attachedTo: 'Bridge', attachMode: 'on' as const };
		const paragraph = planeSight({
			self: { id: 'BridgeKeeper', point: [0, 0], facing: [0, -1] },
			objects: [
				seen('Bridge', [0, -5], { tags: ['bridge', 'landmark'], note: 'it is lowered', movable: false }),
				{ ...person('Forager', [0, -5.2]), ...on },
				{ ...person('Angler', [0.4, -4.8]), ...on },
			],
		});
		assert.match(paragraph, /Forager and Angler on \*Bridge\* \(it is lowered\) 5 paces in front of you/);
		assert.equal(paragraph.match(/Forager/g)?.length, 1, 'not again on their own');
	});

	it('names what is under a thing as beneath it, in one clause', () => {
		const under = { attachedTo: 'Table', attachMode: 'under' as const, movable: true };
		const paragraph = planeSight({
			self: { id: 'Hilde', point: [0, 0], facing: [0, -1] },
			objects: [
				seen('Table', [0, -3], { tags: ['furniture'], movable: false }),
				seen('Cat', [0, -3], { tags: ['item'], ...under }),
				seen('Key', [0, -3], { tags: ['item'], ...under }),
			],
		});
		assert.match(paragraph, /Cat and Key beneath \*Table\* 3 paces in front of you/);
	});
});

function hypot(a:number[], b:number[]):number {
	const n = Math.min(a.length, b.length);
	let s = 0;
	for (let i = 0; i < n; i++) {
		const d = (a[i] ?? 0) - (b[i] ?? 0);
		s += d * d;
	}
	return Math.sqrt(s);
}

describe('formatInventory', () => {
	it('formats filled slots in insertion order', () => {
		assert.equal(
			formatInventory({
				worn: {
					head: { id: 'Helmet', type: 'Helmet' },
					torso: { id: 'Tunic', type: 'Tunic' },
					feet: { id: 'Boots', type: 'Boots' },
					back: { id: 'Pack', type: 'TravelersPack' },
					'hands.left.held': { id: 'Torch', type: 'Torch' },
				},
				purse: 22,
				pockets: [{ id: 'CottageKey', type: 'CottageKey' }],
				pack: { name: 'TravelersPack', items: [{ id: 'GoldCoin', type: 'GoldCoin' }, { id: 'ChestKey', type: 'ChestKey' }] },
			}, 'gold'),
			[
				'head: Helmet',
				'torso: Tunic',
				'feet: Boots',
				'back: TravelersPack',
				'hands.left.held: Torch',
				'Purse: 22 gold',
				'Pockets: CottageKey',
				'Backpack TravelersPack: GoldCoin, ChestKey',
				'Nothing else: what is not listed, you do not have.',
			].join('\n'),
		);
	});

	it('counts the purse in the currency, or bare without one', () => {
		assert.equal(formatInventory({ purse: 3 }, 'shells').split('\n')[0], 'Purse: 3 shells');
		assert.equal(formatInventory({ purse: 3 }).split('\n')[0], 'Purse: 3');
	});

	it('empty bag carries nothing', () => {
		assert.equal(formatInventory({}), 'You carry nothing.');
	});

	it('reads a row as its type, count and note', () => {
		assert.equal(
			formatInventory({ pockets: [{ id: 'Knife', type: 'Knife', count: 2, note: 'sharp' }] }),
			'Pockets: Knife x2 (sharp)\nNothing else: what is not listed, you do not have.',
		);
	});
});

describe('sightSalience', () => {
	it('makes what stands close and ahead most salient, and what is far or behind least', () => {
		const salience = new Map<string, number>();
		sightSalience({
			self: { id: 'Ada', point: [0, 0], facing: [0, -1] },
			objects: [
				{ id: 'Near', point: [0, -1], tags: [] },
				{ id: 'Far', point: [0, -30], tags: [] },
				{ id: 'Behind', point: [0, 1], tags: [] },
			],
		}, salience);
		const [near, far, behind] = ['Near', 'Far', 'Behind'].map((id) => salience.get(id) ?? 0);
		assert.ok(near > behind && behind > 0, `${near} ahead, ${behind} behind`);
		assert.ok(near > far && far > 0, `${near} near, ${far} far`);
	});
});

describe('doingOf', () => {
	it('words what one seen running a verb is doing, as English spells it', () => {
		assert.deepEqual(
			['fire', 'revive', 'stab', 'shoot', 'see', 'die', 'open', 'hex', 'go_to', 'pick_up'].map(doingOf),
			['firing', 'reviving', 'stabbing', 'shooting', 'seeing', 'dying', 'opening', 'hexing', 'going to', 'picking up'],
		);
	});
});

describe('how clearly a thing is made out', () => {
	it('words each tier: clear whole, dim without health or doing, vague by its kind only, none left out', () => {
		assert.deepEqual([1, 0.5, 0.3, 0.2, 0.1, 0.05, 0.01].map((c) => sightTier(c)), ['clear', 'clear', 'dim', 'dim', 'vague', 'vague', 'none']);
		const mira = { ...person('Mira', [0, -3]), hp: 4, maxHP: 12, doing: 'buying bread' };
		const look = (clarity:number):string => planeSight({ self: { id: 'Me', point: [0, 0], facing: [0, -1] }, objects: [asMadeOut({ ...mira, clarity }, true)] });
		assert.match(look(1), /Mira \(4\/12 hp, buying bread\) 3 paces in front of you/);
		assert.match(look(0.3), /Mira 3 paces in front of you/);
		assert.match(look(0.1), /^Figure 3 paces in front of you/);
		assert.doesNotMatch(look(0.1), /Mira/);
		assert.match(planeSight({ self: { id: 'Me', point: [0, 0], facing: [0, -1] }, objects: [asMadeOut(seen('Crate', [0, -3], { clarity: 0.1 }), false)] }), /^Something 3 paces/);
		assert.match(planeSight({ self: { id: 'Me', point: [0, 0], facing: [0, -1] }, objects: [asMadeOut(seen('RedTome', [0, -3], { clarity: 0.1, kind: 'Book' }), false)] }), /^Book 3 paces/, 'its kind, never its title');
	});
});

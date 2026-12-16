import type { WorldbuildingJSON } from 'arc-director';

/** What the camp's gamemaster is asked to build, in the words a player would use. */
export const CAMP_BRIEF = 'Lay out a mining camp on the cliff\'s shelf: a tiny camp of lots on the Shelf, a road up to it from the Meadow, and three Cottages: a Bunkhouse and a Cookhouse in its lots, and an AssayOffice under a hipped slate roof on the Shelf.';

/** The steps a gamemaster took for {@link CAMP_BRIEF}, as a save of world-building keeps them: the camp starts built so. */
export const CAMP_BUILD:WorldbuildingJSON = {
	steps: [
		{ verb: 'zone', args: { name: 'Camp', kind: 'town', at: ['Shelf'], size: 'tiny' }, seed: 59825223, sites: [], points: [[16, 14]] },
		{ verb: 'lay', args: { kind: 'road', a: 'Meadow', b: 'Camp', as: 'Road1' }, seed: 3600998790, points: [[23.5, 28.5], [16.5, 12.5], [16.5, 5.5], [18.5, 4.5], [21.78, 4.67]] },
		{ verb: 'spawn', args: { kind: 'Cottage', as: 'Bunkhouse', in: 'CampLot1', ids: ['Bunkhouse'] }, seed: 4006583042, poses: [{ point: [21, 10.5], facing: [0, 1] }] },
		{ verb: 'spawn', args: { kind: 'Cottage', as: 'Cookhouse', in: 'CampLot2', ids: ['Cookhouse'] }, seed: 3588303717, poses: [{ point: [27, 10.5], facing: [0, 1] }] },
		{ verb: 'spawn', args: { kind: 'Cottage', as: 'AssayOffice', in: 'Shelf', roof: 'hip', roofing: 'slate', ids: ['AssayOffice'] }, seed: 1789542780, poses: [{ point: [9.5, 9.5], facing: [1, 0] }] },
	],
	last: {},
	landmarks: {},
};

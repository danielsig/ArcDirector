import type { GamemasterBrief } from '../../director/GamemasterBriefFeature';

/** The whole map, as an svg rect. */
const WHOLE_MAP = `svg="<rect x='0' y='0' width='16' height='16'/>"`;

/** What the workshop's gamemaster keeps to at the map's edges, whatever it builds: they run on to the horizon. */
export const MAP_EDGES:GamemasterBrief = {
	text: [
		'Edges of the map: the map is 16 by 16 cells, svg x and y from 0 to 16, and the land never ends at its edge. Each tile on an edge runs on past it to the horizon, and four dials say what lies beyond: beyond_north, beyond_south, beyond_east and beyond_west, each forest, meadow, sand or water. Left untouched, every edge is bare Sand out to the horizon.',
		'Whatever you build, make all four edges, their corners and the land beyond them fit it and each other: one ground along each whole edge and round each corner, and each beyond_ dial set to the ground on its edge.',
		'- A meadow, a forest, or anything out in the woods: Woods 2 deep along every edge, then each beyond_ to forest.',
		'- An island: Pond over the whole map first, so water lies on all four edges, then each beyond_ to water; the land goes on the water after.',
		'- A town or a village: Meadow, Woods or Paving on every edge and corner, never bare Sand, then each beyond_ to meadow, or to forest where that edge is Woods.',
	].join('\n'),
	examples: {
		'A meadow ringed by woods': [
			`spawn(Meadow, as=Grass, ${WHOLE_MAP})`,
			`spawn(Woods, as=NorthWoods, svg="<rect x='0' y='0' width='16' height='2'/>")`,
			`spawn(Woods, as=SouthWoods, svg="<rect x='0' y='14' width='16' height='2'/>")`,
			`spawn(Woods, as=WestWoods, svg="<rect x='0' y='2' width='2' height='12'/>")`,
			`spawn(Woods, as=EastWoods, svg="<rect x='14' y='2' width='2' height='12'/>")`,
			'tune(beyond_north, to=forest)',
			'tune(beyond_south, to=forest)',
			'tune(beyond_east, to=forest)',
			'tune(beyond_west, to=forest)',
		].join('\n'),
		'An island': [
			`spawn(Pond, as=Sea, ${WHOLE_MAP})`,
			'tune(beyond_north, to=water)',
			'tune(beyond_south, to=water)',
			'tune(beyond_east, to=water)',
			'tune(beyond_west, to=water)',
		].join('\n'),
		'A town in its fields': [
			`spawn(Meadow, as=Fields, ${WHOLE_MAP})`,
			'tune(beyond_north, to=meadow)',
			'tune(beyond_south, to=meadow)',
			'tune(beyond_east, to=meadow)',
			'tune(beyond_west, to=meadow)',
		].join('\n'),
	},
};

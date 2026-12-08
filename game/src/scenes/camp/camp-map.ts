import { splitGlyphMap, type ChunkFile } from '../../world/decode-glyph-chunk';
import type { EntityLegend, TerrainLegend } from '../../world/decode-glyph-chunk';

/** Levels the shelf stands above the meadow, and the mountain above both. */
export const SHELF = 2;
const MOUNTAIN = 6;

const LEGEND:{ [glyph:string]:TerrainLegend | EntityLegend } = {
	/** The mountain's face behind the shelf. */
	'M': { def: 'cliff', height: MOUNTAIN, blocked: true },
	/** The shelf: open rock and grass, a cliff's face down to the meadow. */
	'^': { def: 'cliff', height: SHELF, blocked: false },
	/** Woods up on the shelf, too thick to walk into. */
	'T': { def: 'forest', height: SHELF, blocked: true },
	'F': { def: 'forest', height: 0, blocked: true },
	'.': { def: 'grass', height: 0 },
	/** Rock fallen from the cliff. */
	'o': { kind: 'entity', def: 'boulder', over: '.' },
	'@': { kind: 'entity', def: 'player_start', over: '.' },
	/** What the camp gathers from and works at, off the road up to the shelf, and the tools lying by them. */
	'Y': { kind: 'entity', def: 'tree', over: '.' },
	'i': { kind: 'entity', def: 'iron_rock', over: '.' },
	'c': { kind: 'entity', def: 'clay_bank', over: '.' },
	'S': { kind: 'entity', def: 'smelter', over: '.' },
	'A': { kind: 'entity', def: 'anvil', over: '.', yaw: Math.PI / 2 },
	'a': { kind: 'entity', def: 'axe', over: '.' },
	'p': { kind: 'entity', def: 'pickaxe', over: '.' },
	's': { kind: 'entity', def: 'shovel', over: '.' },
	/** A draught of each, by the tools. */
	'h': { kind: 'entity', def: 'healing_draught', over: '.' },
	'm': { kind: 'entity', def: 'mana_draught', over: '.' },
};

/** The camp's things by glyph, as minds call them. */
const NAMES = { Y: 'Oak', i: 'IronRock', c: 'ClayBank', S: 'Smelter', A: 'Anvil' };

/** The camp, 2 by 3 chunks: a shelf under the mountain's face, its cliff down to a meadow, woods either side. */
export const CAMP_CHUNKS:ChunkFile[] = splitGlyphMap('camp', LEGEND, [
	'MMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMM',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'T^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^T',
	'F...o.............o.....o......F',
	'F..o..i.......................oF',
	'F..............................F',
	'F.....p........................F',
	'F...............S.A............F',
	'F..............................F',
	'F.................hm...........F',
	'F..............................F',
	'F...............@..............F',
	'F..............................F',
	'F..Y...........................F',
	'F..............................F',
	'F...a..........................F',
	'F..............................F',
	'F..............................F',
	'F....c.........................F',
	'F..............................F',
	'F......s.......................F',
	'F..............................F',
	'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF',
], NAMES);

import { splitGlyphMap, type ChunkFile } from '../../world/decode-glyph-chunk';
import type { EntityLegend, TerrainLegend } from '../../world/decode-glyph-chunk';

/** Levels the shelf stands above the meadow, and the mountain above both. */
export const SHELF = 2;
const MOUNTAIN = 6;

const LEGEND:Record<string, TerrainLegend | EntityLegend> = {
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
};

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
	'F..o..........................oF',
	'F..............................F',
	'F..............................F',
	'F..............................F',
	'F..............................F',
	'F..............................F',
	'F..............................F',
	'F...............@..............F',
	'F..............................F',
	'F..............................F',
	'F..............................F',
	'F..............................F',
	'F..............................F',
	'F..............................F',
	'F..............................F',
	'F..............................F',
	'F..............................F',
	'F..............................F',
	'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF',
], {});

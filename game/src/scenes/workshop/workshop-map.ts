import { splitGlyphMap, type ChunkFile } from '../../world/decode-glyph-chunk';
import type { EntityLegend, TerrainLegend } from '../../world/decode-glyph-chunk';

const LEGEND:{ [glyph:string]:TerrainLegend | EntityLegend } = {
	/** Woods too thick to walk into, all round. */
	'F': { def: 'forest', height: 0, blocked: true },
	'.': { def: 'grass', height: 0 },
	'@': { kind: 'entity', def: 'player_start', over: '.' },
};

/** The workshop, one chunk: an empty meadow to build in, ringed by woods, the player starting in its middle. */
export const WORKSHOP_CHUNKS:ChunkFile[] = splitGlyphMap('workshop', LEGEND, [
	'FFFFFFFFFFFFFFFF',
	'F..............F',
	'F..............F',
	'F..............F',
	'F..............F',
	'F..............F',
	'F..............F',
	'F..............F',
	'F.......@......F',
	'F..............F',
	'F..............F',
	'F..............F',
	'F..............F',
	'F..............F',
	'F..............F',
	'FFFFFFFFFFFFFFFF',
], {});

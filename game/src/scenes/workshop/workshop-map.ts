import { splitGlyphMap, type ChunkFile } from '../../world/decode-glyph-chunk';
import type { EntityLegend, TerrainLegend } from '../../world/decode-glyph-chunk';

const LEGEND:{ [glyph:string]:TerrainLegend | EntityLegend } = {
	'.': { def: 'sand', height: 0 },
	'@': { kind: 'entity', def: 'player_start', over: '.' },
	'"': { def: 'grass', height: 0 },
	'~': { def: 'water', height: 0, blocked: true },
	'T': { kind: 'entity', def: 'palm', over: '"' },
	't': { kind: 'entity', def: 'palm', over: '"', age: 0.5 },
	'o': { kind: 'entity', def: 'boulder', over: '.' },
	'b': { kind: 'entity', def: 'boulder', over: '"' },
};

/** The workshop, one chunk: open sand to build on, going on as sand past its edge, the player starting in its middle. */
export const WORKSHOP_CHUNKS:ChunkFile[] = splitGlyphMap('workshop', LEGEND, [
	'................',
	'................',
	'................',
	'................',
	'................',
	'................',
	'................',
	'................',
	'........@.......',
	'................',
	'................',
	'................',
	'................',
	'................',
	'................',
	'................',
], {});

/** The workshop as the main menu shows it: an oasis, palms standing in grass round a pond, with a few rocks. */
export const WORKSHOP_SHOWCASE_CHUNKS:ChunkFile[] = splitGlyphMap('workshop', LEGEND, [
	'................',
	'....."""........',
	'..""."T"""......',
	'.""T""""t"".""..',
	'..""""""""""T"..',
	'.""T""~~~~""""".',
	'..o"""~~~~~~""".',
	'..""""~~~~~"T"".',
	'.."t"""~~~""""..',
	'...""b""""""""..',
	'....."""T"""..o.',
	'......."""......',
	'........@.......',
	'................',
	'................',
	'................',
], {});

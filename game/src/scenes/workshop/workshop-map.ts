import { splitGlyphMap, type ChunkFile } from '../../world/decode-glyph-chunk';
import type { EntityLegend, TerrainLegend } from '../../world/decode-glyph-chunk';

const LEGEND:Record<string, TerrainLegend | EntityLegend> = {
	/** Woods too thick to walk into, all round. */
	'F': { def: 'forest', height: 0, blocked: true },
	'.': { def: 'grass', height: 0 },
	',': { def: 'plank', height: 0 },
	'%': { def: 'wood_wall', height: 0, blocked: true },
	'>': { def: 'water', height: 0, blocked: true, flow: { x: 1, z: 0 } },
	'd': { kind: 'entity', def: 'door', axis: 'z', over: ',', locked: false },
	'f': { kind: 'entity', def: 'campfire', over: '.' },
	'o': { kind: 'entity', def: 'boulder', over: '.' },
};

/** The workshop, one chunk: open meadow to build in, a hut in the north-east, a campfire, and a river along the south. */
export const WORKSHOP_CHUNKS:ChunkFile[] = splitGlyphMap('workshop', LEGEND, [
	'FFFFFFFFFFFFFFFF',
	'F.........%%%%.F',
	'F.........%,,%.F',
	'F.........%,,%.F',
	'F.........%d%%.F',
	'F..............F',
	'F..............F',
	'F......f.......F',
	'F..............F',
	'F...o..........F',
	'F..............F',
	'F..............F',
	'F..............F',
	'>>>>>>>>>>>>>>>>',
	'F..............F',
	'FFFFFFFFFFFFFFFF',
], {
	d: 'HutDoor',
	f: 'Campfire',
});

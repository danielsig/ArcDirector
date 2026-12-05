import { splitGlyphMap, type ChunkFile } from '../../world/decode-glyph-chunk';
import { GLEN_LEGEND } from './glen-legend';

/**
 * The glen, 2 by 2 chunks: the cliff and the falls west, the cottage north of the river (stone, hip-roofed, a picket
 * fence west of it), the hut and the river chair south (the hut flat-roofed, a rail fence west of it).
 */
export const GLEN_CHUNKS:ChunkFile[] = splitGlyphMap('glen', GLEN_LEGEND, [
	'#FFFFFFFFFFFFFFFFF:FFFFFFFFFFFFF',
	'#..*n.*.....*........*.........F',
	'#.*....*..*.........o.........*F',
	'#...*.....*...........$$$$$$...F',
	'#.*...*n......y.......$T,,,$...F',
	'#....*...m.*.y.y...|||$,,,,$i*.F',
	'#.*.m....*....y....|..$,,,,$k..F',
	'#...*..*..y........|..$$D$&$...F',
	'#...m.*....y..Y...............*F',
	'#.*.....*.y..Y.................F',
	'#....ls.n...........@.........YF',
	'#...wr.........................F',
	'#.*..f...Y..Y...Y.............*F',
	'#...*.....Y..................*.F',
	'#..*...y.Q.....................F',
	'#...Y........................*.F',
	'#..............................F',
	'#..~~O~.o.....L............y...F',
	'#~~N~~~.......................*F',
	'RW~~~~~........................F',
	'R>>>>>>>>>>>>=>>>>>>>>>>>>>>>>>>',
	'#>>>>>>>B>>>>=>>>>>B>>>>>>>>>>>>',
	'#>>>>>>>>>>>>=>>>>>>>>>>>>>>>>>>',
	'#..............................F',
	'#..o......................chu.QF',
	'#....o..............oxp..a.....F',
	'#..................-.g%d%%e.*..F',
	'#..o...*...........-..%j,+.....F',
	'#.................*-..%qb%....*F',
	'#....*.............---%%%%.....F',
	'#.y.......Q.....*...Y.......*..F',
	'#FFFFFFFFFFFF:FFFFFFFFFFFFFFFFFF',
], {
	m: 'FireMushroom',
	n: 'MoonMushroom',
	D: 'CottageDoor',
	k: 'SpareKey',
	T: 'CottageHearth',
	W: 'Falls',
	'=': 'Bridge',
	L: 'BridgeLever',
	d: 'HutDoor',
	h: 'RiverChair',
	f: 'Campfire',
});

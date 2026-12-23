import type { XZ } from '@arc-director/kindling';
import { TILE_HEIGHT, WALL_HEIGHT } from '../../world/constants';
import type { EntityLegend, TerrainLegend } from '../../world/decode-glyph-chunk';

const CLIFF = WALL_HEIGHT / TILE_HEIGHT;

function water(flow:XZ = { x: 0, z: 0 }):TerrainLegend {
	return { def: 'water', height: 0, blocked: true, flow };
}

/** The books on BridgeKeeper's shelves, by item def: the bridge's, then the river's, then the evenings'. */
export const KEEPER_BOOKS:readonly string[] = ['almanac', 'toll_book', 'keepers_log', 'glen_laws', 'river_tales', 'river_chart', 'knot_book', 'mushroom_lore', 'old_songs', 'riddle_book'];

/** A glen tree: a broadleaf wood, a pine here and there. */
const TREE:EntityLegend = { kind: 'entity', def: 'tree', over: '.', pines: 0.25 };

export const GLEN_LEGEND:{ [glyph:string]:TerrainLegend | EntityLegend } = {
	/** The cliff on the west side, as high as the waterfall pours from. */
	'#': { def: 'cliff', height: CLIFF, blocked: true },
	/** The river on the clifftop that feeds the waterfall. */
	'R': { def: 'cliff_water', height: CLIFF, blocked: true, flow: { x: 1, z: 0 } },
	/** Woods too thick to walk into, where the river leaves the glen. */
	'F': { def: 'forest', height: 0, blocked: true },
	/** A dark road into the woods; the road on the map runs up to it. */
	':': { def: 'trail', height: 0, blocked: true },
	/** Thin walls stand on the floor: bodies walk the open halves of their cells. */
	'%': { def: 'wood_wall', height: 0, blocked: true },
	'+': { def: 'window', height: 0, blocked: true },
	/** The cottage's walls and window: thin walls of stone, thicker than boards. */
	'$': { def: 'wood_wall', height: 0, blocked: true, wall: { look: 'stone' } },
	'&': { def: 'window', height: 0, blocked: true, wall: { look: 'stone' } },
	/** The cottage's garden fence of pickets, and the hut's fence of rails. */
	'|': { def: 'wood_wall', height: 0, blocked: true, wall: { look: 'picket' } },
	'-': { def: 'wood_wall', height: 0, blocked: true, wall: { look: 'rail' } },
	'.': { def: 'grass', height: 0 },
	',': { def: 'plank', height: 0 },
	'~': water(),
	'>': water({ x: 1, z: 0 }),
	'<': water({ x: -1, z: 0 }),
	'v': water({ x: 0, z: 1 }),
	'^': water({ x: 0, z: -1 }),
	/** Numpad diagonals: 7 NW, 9 NE, 1 SW, 3 SE. */
	'1': water({ x: -1, z: 1 }),
	'3': water({ x: 1, z: 1 }),
	'7': water({ x: -1, z: -1 }),
	'9': water({ x: 1, z: -1 }),
	'*': TREE,
	/** The mushroom wood grows outward into the glen: its outermost trees are young (`Y`), the next ones half grown (`y`), a sapling here and there (`Q`). */
	'Q': { ...TREE, age: 0.1 },
	'Y': { ...TREE, age: 0.3 },
	'y': { ...TREE, age: 0.65 },
	'o': { kind: 'entity', def: 'boulder', over: '.' },
	/**
	 * Boulders standing in the still pool under the waterfall: ripples all round (`O`), or trailing a little east in
	 * a wide arch (`N`). `B` stands in the current, which draws its ripples.
	 */
	'O': { kind: 'entity', def: 'boulder', over: '~' },
	'N': { kind: 'entity', def: 'boulder', over: '~', wake: { x: 0.24, z: -0.13, spread: 1.5 } },
	'B': { kind: 'entity', def: 'boulder', over: '>' },
	/** A door locked from outside only: no key needed to open it from indoors. Its house has a hip roof, and is BridgeKeeper's: a reader's, with his books. */
	'D': { kind: 'entity', def: 'door', axis: 'z', over: ',', keyID: 'brass', lockedFrom: 'outside', roofShape: 'hip', owner: 'BridgeKeeper', role: 'study', books: KEEPER_BOOKS, flamesLightRoom: true },
	/** A door no key locks. Its house has a flat roof, and is Angler's. */
	'd': { kind: 'entity', def: 'door', axis: 'z', over: ',', locked: false, roofShape: 'flat', owner: 'Angler', flamesLightRoom: true },
	'b': { kind: 'entity', def: 'bed', over: ',' },
	/** A chair facing north, over the river. */
	'h': { kind: 'entity', def: 'chair', over: '.', yaw: Math.PI },
	// The angler's yard and room.
	'a': { kind: 'entity', def: 'fishRack', over: '.' },
	'c': { kind: 'entity', def: 'creel', over: '.', offset: { x: 0.3, z: 0.1 } },
	'u': { kind: 'entity', def: 'bucket', over: '.', offset: { x: -0.1, z: 0.2 } },
	'e': { kind: 'entity', def: 'oars', over: '.', offset: { x: -0.45, z: 0 } },
	'g': { kind: 'entity', def: 'net', over: '.', offset: { x: 0.1, z: 0 } },
	'p': { kind: 'entity', def: 'barrel', over: '.', offset: { x: -0.1, z: 0.15 } },
	'x': { kind: 'entity', def: 'crate', over: '.', offset: { x: 0.15, z: 0.2 }, on: ['bucket'] },
	/** A big shelf on the south wall by the bed, the night's plate and a candle on it, and a chair drawn up to it. */
	'q': { kind: 'entity', def: 'wallShelf', over: ',', offset: { x: -0.15, z: 0.3 }, on: ['plate', 'candles'] },
	'j': { kind: 'entity', def: 'chair', over: ',', yaw: 0, offset: { x: -0.15, z: 1.05 } },
	/** The woodpile against the cottage's east wall, where the spare key lies. */
	'i': { kind: 'entity', def: 'woodpile', over: '.', offset: { x: 0, z: 0.4 } },
	'k': { kind: 'entity', def: 'brass_key', over: '.' },
	'L': { kind: 'entity', def: 'bridge_lever', over: '.', works: 'Bridge' },
	'=': { kind: 'entity', def: 'bridge_span', over: '>' },
	'W': { kind: 'entity', def: 'waterfall', over: '~' },
	// The forager's camp in a clearing in the woods, by the mushrooms: a lean-to open to the fire, a bedroll under it, a woodpile
	// and a basket for the day's mushrooms. The spit runs east–west.
	'f': { kind: 'entity', def: 'campfire', over: '.', yaw: 0, offset: { x: 0, z: -0.4 } },
	'l': { kind: 'entity', def: 'leanTo', over: '.', yaw: 0 },
	/** Under the lean-to, in the cell north of it, its head to the west. */
	'r': { kind: 'entity', def: 'bedroll', over: '.', yaw: Math.PI / 2, offset: { x: 0, z: -0.9 } },
	// Beside the lean-to's west post, logs running north–south.
	'w': { kind: 'entity', def: 'woodpile', over: '.', yaw: Math.PI / 2, offset: { x: -0.25, z: -0.5 } },
	// Beside its east post.
	's': { kind: 'entity', def: 'basket', over: '.', offset: { x: 0.25, z: 0.1 } },
	'm': { kind: 'entity', def: 'fire_mushroom', over: '.', wild: true },
	'n': { kind: 'entity', def: 'moon_mushroom', over: '.', wild: true },
	'@': { kind: 'entity', def: 'player_start' },
};

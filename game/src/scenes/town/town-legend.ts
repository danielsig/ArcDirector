import type { HouseRole } from '../../kit/houses/furnishings';
import type { BesideProp } from '../../kit/props/dressing-plan';
import type { EntityLegend, TerrainLegend } from '../../world/decode-glyph-chunk';

/** Cobbles: the square, the quay and the bridge's ends. */
const COBBLE:TerrainLegend = { def: 'cobble', height: 0 };

/** What the town's houses are: tall ones of three floors round the square, two floors behind it, and cottages of one. */
const HOUSES = {
	tall: { floors: 3, dormers: 2, chimneys: 2 },
	two: { floors: 2, dormers: 1, chimneys: 1 },
	cottage: { floors: 1, dormers: 1, chimneys: 1 },
} as const;

/** A house's door, `axis` across its wall, no key to it: its house is `size`, steeply slate-roofed, `owner`'s and for `role`; with `arch` it is set in a stone arch. */
function houseDoor(axis:'x' | 'z', owner:string, size:keyof typeof HOUSES, role:HouseRole, arch?:true):EntityLegend {
	return { kind: 'entity', def: 'door', axis, over: ';', locked: false, roof: 'slate', pitch: 52, owner, role, arch, ...HOUSES[size] };
}

/** How high a market stall's counter stands, where its goods are set out. */
const COUNTER = 0.96;
/** What `prop` sets out on a stall's counter, `right` along it. */
const onCounter = (prop:BesideProp['prop'], right:number, forward = 0.62):BesideProp => ({ prop, right, forward, up: COUNTER });

/** Each stall crammed with what it sells, by its glyph: on its counter, behind its keeper and on either side. */
const STALL_GOODS:{ readonly [glyph:string]:BesideProp[] } = {
	// The baker's: bread heaped on the counter, sacks of flour and a barrel beside.
	'1': [onCounter('breadBasket', -0.75), onCounter('breadBasket', 0.15, 0.7), onCounter('lantern', 0.95), { prop: 'chalkboard', right: 1.85, forward: 0.85, yaw: -0.3 }, { prop: 'sacks', right: -1.85, forward: -0.2 }, { prop: 'barrel', right: 1.85, forward: -0.5 }, { prop: 'crate', right: -1.8, forward: -0.85 }],
	// The greengrocer's and herbwife's: herbs drying overhead, shelves of potions, lavender, a mortar and trinkets.
	'2': [
		{ prop: 'herbs', right: 0, forward: -1.2, up: 0.05 },
		{ prop: 'bottleShelf', right: -0.55, forward: -0.85 },
		{ prop: 'bottleShelf', right: 0.55, forward: -0.85 },
		onCounter('lavender', -1.0), onCounter('mortar', -0.45), onCounter('basket', 0.15), onCounter('trinkets', 0.85),
		{ prop: 'lavender', right: -1.75, forward: 0.7 }, { prop: 'lavender', right: -1.95, forward: 0.3 },
		{ prop: 'crate', right: 1.8, forward: -0.3 }, { prop: 'basket', right: 1.8, forward: -0.3, up: 0.42 },
		{ prop: 'chalkboard', right: 1.85, forward: 0.85, yaw: 0.3 },
	],
	// The innkeeper's: kegs behind, ale and bottles on the counter, barrels at the side.
	'3': [{ prop: 'kegs', right: 0, forward: -0.8 }, onCounter('tankards', -0.8, 0.5), onCounter('candles', -0.2, 0.5), onCounter('bottles', 0.95, 0.5), { prop: 'chalkboard', right: -1.85, forward: 0.85, yaw: 0.3 }, { prop: 'barrel', right: 1.8, forward: -0.4 }, { prop: 'barrel', right: 1.85, forward: 0.15 }],
	// The chandler's: candles and lanterns on the counter, barrels and buckets of his own make beside.
	'4': [onCounter('candles', -1.0), onCounter('lantern', -0.4), onCounter('trinkets', 0.3), onCounter('candles', 0.95), { prop: 'barrel', right: -1.85, forward: -0.4 }, { prop: 'barrel', right: -1.8, forward: 0.2 }, { prop: 'bucket', right: 1.75, forward: 0.6 }, { prop: 'bucket', right: 1.95, forward: 0.25 }, { prop: 'pots', right: 1.8, forward: -0.6 }],
	// The fishmonger's: the catch in a basket, fish drying behind, a creel, a net and buckets.
	'5': [onCounter('basket', -0.8), { prop: 'fishRack', right: 0, forward: -0.85 }, { prop: 'creel', right: 1.75, forward: 0.6 }, { prop: 'net', right: -1.9, forward: -0.4 }, { prop: 'barrel', right: 1.8, forward: -0.5 }, { prop: 'bucket', right: 1.8, forward: -0.5, up: 0.62 }, { prop: 'bucket', right: -1.75, forward: 0.7 }],
};

/**
 * At the tavern's bar, from its middle (its front toward the room): kegs and shelves of bottles on the wall behind the
 * barman, bar stools before it facing it, and ale, bottles and candles on it.
 */
const BAR_GOODS:BesideProp[] = [
	{ prop: 'kegs', right: 0, forward: -1.6 },
	{ prop: 'bottleShelf', right: -1.3, forward: -1.74 },
	{ prop: 'bottleShelf', right: 1.3, forward: -1.74 },
	...[-1.6, -0.55, 0.55, 1.6].map((right):BesideProp => ({ prop: 'barStool', right, forward: 1.0, yaw: Math.PI })),
	{ prop: 'tankards', right: 0.9, forward: 0.13, up: COUNTER },
	{ prop: 'bottles', right: -0.9, forward: 0.13, up: COUNTER },
	{ prop: 'candles', right: 0, forward: 0.13, up: COUNTER },
];

/** The tavern's bar, along the room's west wall, facing the room: one counter of its cells; its middle one holds what stands at it. */
const BAR:EntityLegend = { kind: 'entity', def: 'counter_bar', over: ';', yaw: Math.PI / 2 };

/** A prop standing on `over`. */
function prop(def:string, over:string):EntityLegend {
	return { kind: 'entity', def, over };
}

/** A bench on the square, facing the fountain. */
const SQUARE_BENCH:EntityLegend = { ...prop('bench', 'c'), faces: 'Fountain' };

export const TOWN_LEGEND:{ [glyph:string]:TerrainLegend | EntityLegend } = {
	/** Woods too thick to walk into, all round. */
	'#': { def: 'forest', height: 0, blocked: true },
	/** Dark roads into the woods, which the dirt roads run up to. */
	':': { def: 'trail', height: 0, blocked: true },
	'.': { def: 'grass', height: 0 },
	',': { def: 'dirt', height: 0 },
	'c': COBBLE,
	/** The river, running south. */
	'~': { def: 'water', height: 0, blocked: true, flow: { x: 0, z: 1 } },
	/** The humped stone bridge over the river. */
	'=': { kind: 'entity', def: 'arch_bridge', over: '~' },
	/** The mountain's foot, north-east. */
	'^': { def: 'cliff', height: 6, blocked: true },
	/** The palisade round the west bank. */
	'|': { def: 'wood_wall', height: 0, blocked: true, wall: { look: 'palisade' } },
	/** The houses' walls and windows: plaster in a timber frame, and stone round the square's grandest. Board floors. */
	'%': { def: 'wood_wall', height: 0, blocked: true, wall: { look: 'halfTimber' } },
	'+': { def: 'window', height: 0, blocked: true, wall: { look: 'halfTimber' } },
	'&': { def: 'wood_wall', height: 0, blocked: true, wall: { look: 'stone' } },
	'$': { def: 'window', height: 0, blocked: true, wall: { look: 'stone' } },
	';': { def: 'plank', height: 0 },
	'O': { kind: 'entity', def: 'fountain', over: 'c' },
	/** The banners on the square, facing the bridge. */
	'!': { kind: 'entity', def: 'banner_river', over: 'c', yaw: -Math.PI / 4 },
	'?': { kind: 'entity', def: 'banner_stag', over: 'c', yaw: -Math.PI / 4 },
	/** The carter's cart, its drawbar east. */
	'w': { kind: 'entity', def: 'handCart', over: 'c', yaw: Math.PI / 2 },
	/** The quay down to the water. */
	's': COBBLE,
	/** A tree of the woods round the town, every other one a pine. */
	'*': { kind: 'entity', def: 'tree', over: '.', pines: 0.5 },
	'b': { kind: 'entity', def: 'boulder', over: '~' },
	'o': { kind: 'entity', def: 'boulder', over: '.' },
	/** The two gates in the palisade: on the west road, and at the bridge. Open, with no lock. */
	'g': { kind: 'entity', def: 'gate', axis: 'x', over: ',', locked: false, open: true },
	'q': { kind: 'entity', def: 'gate', axis: 'x', over: 'c', locked: false, open: true },
	// What the wilds are worked for, and the smithy that works it.
	'i': prop('iron_rock', ','),
	'y': prop('clay_bank', ','),
	'f': prop('smelter', ','),
	'a': { kind: 'entity', def: 'anvil', over: ',', yaw: Math.PI / 2 },
	// The stalls on the square, each crammed with what it sells under an awning of its colors, and a banner of its sign
	// down its counter's front: three along its north side facing south, one before the cooper's facing the fountain,
	// one by the fishmonger's facing north. The alehouse's drinkers sit at its counter, so it hangs no banner.
	'1': { ...prop('stall_market', 'c'), yaw: 0, awning: 'bakery', banner: 'loaf', beside: STALL_GOODS['1'] },
	'2': { ...prop('stall_market', 'c'), yaw: 0, awning: 'herbalist', banner: 'bottle', beside: STALL_GOODS['2'] },
	'3': { ...prop('stall_market_bench', 'c'), yaw: 0, awning: 'alehouse', beside: STALL_GOODS['3'] },
	'4': { ...prop('stall_market', 'c'), yaw: -Math.PI / 2, awning: 'chandler', banner: 'candle', beside: STALL_GOODS['4'] },
	'5': { ...prop('stall_market', 'c'), yaw: Math.PI, awning: 'fishmonger', banner: 'fish', beside: STALL_GOODS['5'] },
	'l': prop('woodpile', '.'),
	/** The tannery's vats, and its hide racks. */
	'v': prop('barrel', '.'),
	'k': prop('fishRack', '.'),
	'x': prop('crate', 'c'),
	/** The benches on the square; the one north-west of the fountain is where the greengrocer's father sits. */
	'h': SQUARE_BENCH,
	'(': SQUARE_BENCH,
	'j': prop('sawhorse', '.'),
	/** The fishers' seats on the east bank, facing west over the river. */
	'r': { kind: 'entity', def: 'chair', over: '.', yaw: -Math.PI / 2 },
	// The houses round the square and behind it, the tavern and the cooper's under stone arches.
	'A': houseDoor('z', 'Hilda', 'two', 'shop'),
	'B': houseDoor('z', 'Maud', 'two', 'shop'),
	'C': houseDoor('z', 'Garrick', 'tall', 'tavern', true),
	'D': houseDoor('x', 'Aldous', 'tall', 'home'),
	'E': houseDoor('x', 'Godric', 'tall', 'shop', true),
	'F': houseDoor('x', 'Wat', 'two', 'shop'),
	'G': houseDoor('z', 'Hob', 'two', 'workshop'),
	'H': houseDoor('z', 'Joan', 'two', 'workshop'),
	'I': houseDoor('x', 'Dunstan', 'two', 'workshop'),
	'J': houseDoor('x', 'Ingram', 'two', 'smithy'),
	'T': houseDoor('z', 'Ragnald', 'two', 'workshop'),
	// The cottages on the west bank.
	'K': houseDoor('x', 'Colm', 'cottage', 'farm'),
	'L': houseDoor('z', 'Sibyl', 'cottage', 'home'),
	'M': houseDoor('z', 'Rolf', 'cottage', 'farm'),
	'N': houseDoor('x', 'Alaric', 'cottage', 'home'),
	'P': houseDoor('x', 'Isolde', 'cottage', 'home'),
	'Q': houseDoor('z', 'Bertram', 'two', 'farm'),
	'R': houseDoor('x', 'Odo', 'cottage', 'farm'),
	'S': houseDoor('x', 'Greta', 'cottage', 'workshop'),
	'U': houseDoor('z', 'Jory', 'cottage', 'home'),
	'W': houseDoor('z', 'Agnes', 'cottage', 'home'),
	'X': houseDoor('z', 'Huw', 'two', 'workshop'),
	/** The tavern's hearth on its north wall, astride its cell and the crowd's, and the talk and laughter of its room. */
	'Z': { kind: 'entity', def: 'hearth', over: ';', offset: { x: 0.5, z: 0 } },
	'Y': { kind: 'entity', def: 'crowd', over: ';' },
	'[': BAR,
	']': { ...BAR, beside: BAR_GOODS },
	/** Street lamps round the square and along the roads, lit from dusk to dawn. */
	'p': { kind: 'entity', def: 'lamp_post', over: 'c' },
	'u': { kind: 'entity', def: 'lamp_post', over: '.' },
	't': prop('trash', '.'),
	'z': prop('trash', 'c'),
	// The fishers' buckets by their seats on the river bank: north of the one, behind the other, clear of the ways to them.
	'/': { ...prop('bucket', '.'), offset: { x: 0.1, z: 0.3 } },
	')': { ...prop('bucket', '.'), offset: { x: -0.35, z: -0.35 } },
	// Where the west bank and the crafts work: vegetable and herb beds, bee skeps, a loom, a potter's wheel, a wash tub
	// by the river, a chopping block in the woods, and the tannery's scraping beam and vat.
	'V': { ...prop('vegetableBed', '.'), yaw: 0 },
	'6': { ...prop('vegetableBed', '.'), yaw: 0 },
	'7': { ...prop('herbBed', '.'), yaw: 0 },
	'8': prop('beehive', '.'),
	'9': prop('beehive', '.'),
	'n': { ...prop('loom', '.'), yaw: -Math.PI / 2 },
	'm': prop('potterWheel', '.'),
	'd': prop('washTub', '.'),
	'0': prop('choppingBlock', '.'),
	'-': { ...prop('hideBeam', '.'), yaw: 0 },
	'e': prop('barrel', '.'),
	/** Where the painting was painted from. */
	'@': { kind: 'entity', def: 'player_start', over: '.' },
};

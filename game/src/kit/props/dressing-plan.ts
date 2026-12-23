import { NEIGHBORS4, yawToward, type XZ } from '@arc-director/kindling';
import { CELL_SIZE, CHUNK_SIZE, TILE_HEIGHT } from '../../world/constants';
import type { DemoChunk } from '../../world/demo-chunk';
import type { GlyphTerrain, ScenePlan } from '../../world/GlyphTerrain';
import { solidAt, straightRun, wallStyle, WINDOW } from '../walls/thin-wall';

/**
 * Where scene dressing goes: the props a map draws, and the lawn kept clear of every prop and of the roads
 * (`roads.ts`). Pure planning, no rendering: the chunk meshes draw it and `dressing-colliders.ts` makes the big
 * pieces solid, from the same plan.
 */

/** Everyday props. These names are what sight would say if they were ever entities. */
export const PROP_IDS = [
	'broom',
	'bucket',
	'barrel',
	'crate',
	'flowerbed',
	'table',
	'chair',
	'bench',
	'well',
	'woodpile',
	'wheelbarrow',
	'cart',
	'handCart',
	'sawhorse',
	'sacks',
	'lantern',
	'shelf',
	'jars',
	'bookshelf',
	'weaponRack',
	'bed',
	'trunk',
	'pots',
	'urn',
	'basket',
	'rottenBasket',
	'drums',
	'fallenColumn',
	'rubble',
	'bones',
	'brazier',
	'curtains',
	'wallShelf',
	'plate',
	'fishRack',
	'creel',
	'oars',
	'net',
	'leanTo',
	'bedroll',
	'questBoard',
	'bottles',
	'bottleShelf',
	'kegs',
	'tankards',
	'candles',
	'hangingLantern',
	'roundTable',
	'longTable',
	'stool',
	'barStool',
	'armchair',
	'bigBed',
	'armorStand',
	'shield',
	'trophy',
	'wallBanner',
	'furRug',
	'rug',
	'trash',
	'trinkets',
	'herbs',
	'lavender',
	'breadBasket',
	'mortar',
	'chalkboard',
	'stairs',
	'vegetableBed',
	'herbBed',
	'beehive',
	'loom',
	'potterWheel',
	'washTub',
	'choppingBlock',
	'hideBeam',
] as const;

export type PropID = (typeof PROP_IDS)[number];

export function isPropID(def:string):def is PropID {
	return (PROP_IDS as readonly string[]).includes(def);
}

/** Capitalized sight nouns. Dressing that is no thing of its own (`syncFurniture`) must never produce these in a prompt. */
export const DRESSING_SIGHT_WORDS = [
	'Broom',
	'Bucket',
	'Barrel',
	'Crate',
	'Flowerbed',
	'Table',
	'Chair',
	'Bench',
	'Well',
	'Woodpile',
	'Wheelbarrow',
	'Cart',
	'HandCart',
	'Sawhorse',
	'Sacks',
	'Lantern',
	'Shelf',
	'Jars',
	'WeaponRack',
	'Bed',
	'Chest',
	'Pots',
	'Urn',
	'Basket',
	'RottenBasket',
	'Drums',
	'FallenColumn',
	'Rubble',
	'Bones',
	'Brazier',
	'Curtains',
	'WallShelf',
	'Plate',
	'FishRack',
	'Creel',
	'Oars',
	'Net',
	'LeanTo',
	'Bedroll',
] as const;

/** Backward tilt, in radians. Lifts the handle top back toward a wall behind the broom. */
export const BROOM_LEAN = 0.24;
/** How far behind its foot the handle top rests: stand the broom this far out from a wall. */
export const BROOM_REACH = 1.3 * Math.sin(BROOM_LEAN);

/** Ground each prop blocks: a cylinder (`round`, diameter `w`) or a box `w` × `d` in its own frame. None: walk through it. */
export const PROP_FOOTPRINT:Record<PropID, { w:number; d:number; round?:boolean } | null> = {
	broom: null,
	bucket: { w: 0.32, d: 0.32, round: true },
	barrel: { w: 0.44, d: 0.44, round: true },
	crate: { w: 0.42, d: 0.42 },
	flowerbed: { w: 0.72, d: 0.36 },
	table: { w: 0.92, d: 0.62 },
	chair: { w: 0.4, d: 0.38 },
	bench: { w: 1.1, d: 0.36 },
	well: { w: 1.24, d: 1.24, round: true },
	woodpile: { w: 0.62, d: 0.45 },
	wheelbarrow: { w: 0.7, d: 1.6 },
	cart: { w: 1.2, d: 1.4 },
	handCart: { w: 1.25, d: 2.6 },
	sawhorse: { w: 1.4, d: 0.6 },
	sacks: { w: 0.55, d: 0.5 },
	lantern: null,
	shelf: null,
	jars: null,
	bookshelf: null,
	questBoard: null,
	weaponRack: { w: 0.9, d: 0.34 },
	bed: { w: 0.8, d: 1.4 },
	trunk: { w: 0.52, d: 0.34 },
	pots: { w: 0.7, d: 0.6 },
	urn: { w: 0.4, d: 0.4, round: true },
	basket: { w: 0.44, d: 0.44, round: true },
	rottenBasket: { w: 0.44, d: 0.44, round: true },
	drums: { w: 0.9, d: 0.6 },
	fallenColumn: { w: 2.9, d: 0.6 },
	rubble: { w: 0.8, d: 0.7 },
	bones: null,
	brazier: { w: 0.56, d: 0.56, round: true },
	curtains: null,
	wallShelf: null,
	plate: null,
	fishRack: { w: 1.3, d: 0.3 },
	creel: { w: 0.4, d: 0.4, round: true },
	oars: null,
	net: { w: 1.1, d: 0.5 },
	// Too low to stand under: a bedroll under it is got into from its open front.
	leanTo: { w: 1.95, d: 1.2 },
	bedroll: null,
	bottles: null,
	bottleShelf: { w: 1.06, d: 0.32 },
	kegs: { w: 1.4, d: 0.6 },
	tankards: null,
	candles: null,
	hangingLantern: null,
	roundTable: { w: 1.1, d: 1.1, round: true },
	longTable: { w: 2.0, d: 0.8 },
	stool: { w: 0.36, d: 0.36, round: true },
	barStool: { w: 0.4, d: 0.4, round: true },
	armchair: { w: 0.62, d: 0.6 },
	bigBed: { w: 1.6, d: 2.0 },
	armorStand: { w: 0.5, d: 0.45 },
	shield: null,
	trophy: null,
	wallBanner: null,
	furRug: null,
	rug: null,
	trash: null,
	trinkets: null,
	herbs: null,
	lavender: null,
	breadBasket: null,
	mortar: null,
	chalkboard: { w: 0.66, d: 0.3 },
	stairs: { w: 3.1, d: 1.0 },
	vegetableBed: { w: 2.0, d: 1.0 },
	herbBed: { w: 2.0, d: 1.0 },
	beehive: { w: 0.55, d: 0.55, round: true },
	loom: { w: 1.45, d: 0.7 },
	potterWheel: { w: 1.0, d: 0.6 },
	washTub: { w: 0.75, d: 0.75, round: true },
	choppingBlock: { w: 0.55, d: 0.55, round: true },
	hideBeam: { w: 0.6, d: 1.5 },
};

/** Props fixed to a wall, by depth: a map glyph puts its back flat on the nearest wall (`onWall`), facing out. */
export const WALL_MOUNTED:{ [propID in PropID]?:number } = {
	shelf: 0.2,
	wallShelf: 0.38,
	questBoard: 0.08,
	shield: 0.08,
	trophy: 0.3,
	wallBanner: 0.06,
	herbs: 0.2,
};

/** How far out from its middle each small thing set on a table reaches (m): the room it takes there. */
export const SET_ON_TOP:{ [propID in PropID]?:number } = {
	tankards: 0.18,
	bottles: 0.16,
	candles: 0.09,
	lantern: 0.1,
	plate: 0.13,
};

/** The room a thing set on a table takes when {@link SET_ON_TOP} and its footprint say none (m). */
export const SET_ON_TOP_UNLISTED = 0.1;

/** Props set on a table that hang high over it, by how high (m): a lantern on a chain, out of the way of hands on the top. */
export const HANGS_OVER:{ [propID in PropID]?:number } = {
	hangingLantern: 0.75,
};

/** Props that burn with an open flame: none stands or hangs near cloth that hangs ({@link DRAPES}). */
export const OPEN_FLAMES:ReadonlySet<PropID> = new Set(['candles', 'lantern', 'hangingLantern', 'brazier']);

/** Cloth that hangs over the floor, by how wide it hangs across its front (m): curtains on their rod. */
export const DRAPES:{ [propID in PropID]?:number } = {
	curtains: WINDOW.width + 0.32,
};

/** How near an open flame may come to a drape, over the ground (m): out of reach of the cloth swaying or catching. */
export const FLAME_CLEARANCE = 0.6;

/** Height of the top of props that something hovers over, such as flies over rotten fruit. */
export const PROP_HEIGHT:{ [propID in PropID]?:number } = {
	rottenBasket: 0.27,
};

/** Height of a table's top: tall enough for the thighs and knees of whoever sits at it, robes included. */
export const TABLE_TOP = 0.84;

/** Height of a cart's bed, the floor its riders' feet rest on: its bench stands a chair's height over it. */
export const CART_FLOOR = 0.35;

/** Height of a hand cart's bed, on its four tall wheels. */
export const HAND_CART_FLOOR = 0.72;

/**
 * Height of the top of a bar stool's footrest ring, the floor its sitter's feet rest on: its seat stands a stool's height
 * over it, about as far under a bar's top as a chair's is under a table's, so a sitter's elbows reach the bar.
 */
export const BAR_STOOL_FOOTREST = 0.18;

/** Height of the top of props other props can rest on (`on` in a map legend). */
export const PROP_TOP:{ [propID in PropID]?:number } = {
	chair: 0.47,
	table: TABLE_TOP,
	roundTable: TABLE_TOP,
	longTable: TABLE_TOP,
	shelf: 1.32,
	wallShelf: 0.645,
	crate: 0.42,
	barrel: 0.62,
};

export type DressingProp = {
	prop:PropID;
	x:number;
	y:number;
	z:number;
	yaw:number;
	/** What the map calls it, if anything. */
	name?:string;
	/** Something else stands on it, so it is no use to sit on. */
	topped?:boolean;
};

function place(prop:PropID, x:number, y:number, z:number, yaw = 0):DressingProp {
	return { prop, x, y, z, yaw };
}

/** Which prop stands where: what a gamemaster's edits to the plan, and its named props, go by. */
export function propKey(spot:Pick<DressingProp, 'prop' | 'x' | 'z'>):string {
	return `${spot.prop}_${spot.x.toFixed(2)}_${spot.z.toFixed(2)}`;
}

/**
 * The dressing a map draws itself: the goods around each marketplace stall, the props it places with a prop glyph,
 * and the curtains at each window. What a bare house is furnished with is `roomProps` (`furnishings.ts`).
 */
export function planProps(terrain:GlyphTerrain):DressingProp[] {
	return [...stallProps(terrain), ...glyphProps(terrain), ...windowProps(terrain)];
}

/** Curtains on the inside of every window, hung from that floor's height: the side whose floor is a room's boards. */
function windowProps(terrain:GlyphTerrain):DressingProp[] {
	const out:DressingProp[] = [];
	for (const chunk of terrain.chunks) {
		chunk.forEachTile((tile, lx, lz) => {
			const run = tile.def === 'window' ? straightRun(terrain, chunk.tileCoord(lx, lz)) : undefined;
			if (!run) {
				return;
			}
			const [ax, az] = run === 'x' ? [0, 1] : [1, 0];
			const inward = [1, -1].find((s) => terrain.tileAt(chunk.tileCoord(lx + ax * s, lz + az * s))?.def === 'plank');
			if (inward === undefined) {
				return;
			}
			const c = chunk.worldCellCenter(lx, lz);
			const off = wallStyle(tile).thickness / 2 + 0.02;
			const floor = terrain.tileAt(chunk.tileCoord(lx + ax * inward, lz + az * inward))!.height * TILE_HEIGHT;
			out.push(place('curtains', c.x + ax * inward * off, floor, c.z + az * inward * off, yawToward(-ax * inward, -az * inward)));
		});
	}
	return out;
}

/** `props` but for every open flame ({@link OPEN_FLAMES}) under a drape ({@link DRAPES}) or within {@link FLAME_CLEARANCE} of it: a table under a draped window keeps no candles. */
export function clearOfDrapes(props:readonly DressingProp[]):DressingProp[] {
	const drapes = props.filter((spot) => DRAPES[spot.prop] !== undefined);
	const isNearDrape = (flame:DressingProp):boolean => drapes.some((drape) => {
		const [dx, dz] = [flame.x - drape.x, flame.z - drape.z];
		const [cos, sin] = [Math.cos(drape.yaw), Math.sin(drape.yaw)];
		// Across the cloth (along its right) past its edge, and out before or behind it.
		const across = Math.max(0, Math.abs(dx * cos - dz * sin) - DRAPES[drape.prop]! / 2);
		return Math.hypot(across, dx * sin + dz * cos) < FLAME_CLEARANCE;
	});
	return props.filter((spot) => !OPEN_FLAMES.has(spot.prop) || !isNearDrape(spot));
}

/** A stall faces the middle of its chunk: stalls in the north half turn round to face south. */
export function stallYaw(localZ:number):number {
	return localZ > CHUNK_SIZE / 2 ? Math.PI : 0;
}

/** One prop beside a stall: `right` and `forward` in meters in the stall's frame (+Z its customer side), and `up` over the ground (on its counter, under its roof). */
export type BesideProp = { prop:PropID; right:number; forward:number; up?:number; yaw?:number };

function stallProps(terrain:GlyphTerrain):DressingProp[] {
	const out:DressingProp[] = [];
	for (const chunk of terrain.chunks) {
		for (const ent of chunk.entities) {
			if (!ent.beside) {
				continue;
			}
			const center = chunk.worldCellCenter(ent.localX, ent.localZ);
			const yaw = ent.yaw ?? stallYaw(ent.localZ);
			const cos = Math.cos(yaw);
			const sin = Math.sin(yaw);
			for (const spot of ent.beside) {
				// The stall's own frame turned by its yaw, as Three.js turns the mesh.
				const x = center.x + spot.right * cos + spot.forward * sin;
				const z = center.z - spot.right * sin + spot.forward * cos;
				out.push(place(spot.prop, x, spot.up ?? 0, z, yaw + (spot.yaw ?? 0)));
			}
		}
	}
	return out;
}

/**
 * How far from a wall a prop stands with its back flat on it, twice over (as `onWall` takes it): a box its depth, the
 * broom where its handle rests on the wall. Round props and loose small things stand where their cell puts them.
 */
function standDepth(def:PropID):number | undefined {
	if (def === 'broom') {
		return BROOM_REACH * 2;
	}
	const foot = PROP_FOOTPRINT[def];
	return foot && !foot.round ? foot.d : undefined;
}

/** How far apart props set on top of one stand (m), side by side across its front. */
const ON_TOP_SPACING = 0.3;

/** Prop `i` of the `tops` set on one, moved across its front so they stand side by side, centered on it. */
function sideBySide(top:DressingProp, i:number, tops:readonly DressingProp[]):DressingProp {
	const shift = (i - (tops.length - 1) / 2) * ON_TOP_SPACING;
	return { ...top, x: top.x + Math.cos(top.yaw) * shift, z: top.z - Math.sin(top.yaw) * shift };
}

/**
 * Props a chunk map places with a glyph whose entity `def` is a prop id. A legend `yaw` turns it; without
 * one it faces the thing its legend `faces`, else away from a wall it stands against, flush on it, else turns by a hash
 * of its cell.
 */
function glyphProps(terrain:GlyphTerrain):DressingProp[] {
	const out:DressingProp[] = [];
	for (const chunk of terrain.chunks) {
		for (const ent of chunk.entities) {
			if (!isPropID(ent.def)) {
				continue;
			}
			const center = chunk.worldCellCenter(ent.localX, ent.localZ);
			const x = center.x + (ent.offset?.x ?? 0);
			const z = center.z + (ent.offset?.z ?? 0);
			const y = (chunk.tile(ent.localX, ent.localZ)?.height ?? 0) * TILE_HEIGHT + (ent.offset?.y ?? 0);
			const def = ent.def;
			const on = (ent.on ?? []).filter(isPropID);
			const turned = ent.yaw ?? (ent.faces === undefined ? undefined : yawFacing(terrain, x, z, ent.faces));
			const beside = turned === undefined && wallBeside(chunk, ent.localX, ent.localZ);
			const depth = WALL_MOUNTED[def] ?? (beside ? standDepth(def) : undefined);
			if (depth !== undefined) {
				const [own, ...tops] = onWall(terrain, [def, ...on], { x, z }, depth, [y, ...on.map(() => y + (PROP_TOP[def] ?? 0))]);
				out.push({ ...own!, name: ent.name, topped: on.length > 0 }, ...tops.map(sideBySide));
				continue;
			}
			const yaw = turned ?? glyphYaw(chunk, ent.localX, ent.localZ);
			out.push({ ...place(ent.def, x, y, z, yaw), name: ent.name, topped: on.length > 0 });
			out.push(...on.map((top) => place(top, x, y + (PROP_TOP[def] ?? 0), z, yaw)).map(sideBySide));
		}
	}
	return out;
}

/** The yaw that turns a prop at `x`, `z` to face the thing the map calls `name` (its front toward it, as its sitters face); none when the map has no such thing. */
function yawFacing(terrain:GlyphTerrain, x:number, z:number, name:string):number | undefined {
	for (const chunk of terrain.chunks) {
		const ent = chunk.entities.find((one) => one.name === name);
		if (ent) {
			const at = chunk.worldCellCenter(ent.localX, ent.localZ);
			return yawToward(x - at.x, z - at.z);
		}
	}
	return undefined;
}

/** Whether a wall stands on one of the cell's four sides. */
function wallBeside(chunk:DemoChunk, lx:number, lz:number):boolean {
	return NEIGHBORS4.some(([dx, dz]) => !!chunk.tile(lx + dx, lz + dz)?.blocked);
}

function glyphYaw(chunk:DemoChunk, lx:number, lz:number):number {
	for (const [dx, dz] of NEIGHBORS4) {
		if (chunk.tile(lx + dx, lz + dz)?.blocked) {
			return yawToward(dx, dz);
		}
	}
	const n = Math.sin(chunk.origin.cx * 913.1 + chunk.origin.cz * 271.3 + lx * 127.1 + lz * 311.7) * 43758.5453;
	return (n - Math.floor(n)) * Math.PI * 2;
}

/**
 * Wall-mounted props: march out from `p` along the four grid directions to the nearest wall,
 * put the props' backs (half `depth` behind their origin) flat against it, and face them away.
 * `heights` lifts each prop (e.g. jars onto the shelf). Nothing within a meter and a half: none placed.
 */
export function onWall(terrain:GlyphTerrain, props:PropID[], p:XZ, depth:number, heights:number[] = []):DressingProp[] {
	const step = 0.05;
	let best:{ x:number; z:number; yaw:number; d:number } | undefined;
	for (const [dx, dz] of NEIGHBORS4) {
		for (let d = 0; d <= 1.5; d += step) {
			const x = p.x + dx * d;
			const z = p.z + dz * d;
			if (solidAt(terrain, x, z)) {
				if (!best || d < best.d) {
					// The wall face sits where the march entered the blocked tile.
					const face = d - step * 0.5;
					best = { x: p.x + dx * (face - depth * 0.5), z: p.z + dz * (face - depth * 0.5), yaw: yawToward(dx, dz), d };
				}
				break;
			}
		}
	}
	return best ? props.map((prop, i) => place(prop, best.x, heights[i] ?? 0, best.z, best.yaw)) : [];
}

let clearedFor:ScenePlan | undefined;
let clearedCells = new Set<string>();
/** How far a grass card's blades reach out from where it stands, kept clear of the road. */
const BLADE_REACH = 0.3;

function cellKey(x:number, z:number):string {
	return `${Math.floor(x)},${Math.floor(z)}`;
}

/** Grass cards stay off the road, out of its reach, and off the ground a prop is standing on. */
export function grassCleared(terrain:GlyphTerrain, x:number, z:number):boolean {
	if (terrain.plan !== clearedFor) {
		clearedFor = terrain.plan;
		clearedCells = new Set();
		for (const spot of terrain.plan.props) {
			for (let dz = -1; dz <= 1; dz++) {
				for (let dx = -1; dx <= 1; dx++) {
					const cx = spot.x + dx;
					const cz = spot.z + dz;
					if (Math.hypot(cx - spot.x, cz - spot.z) < 1.05) {
						clearedCells.add(cellKey(cx, cz));
					}
				}
			}
		}
	}
	return clearedCells.has(cellKey(x, z)) || terrain.plan.roadAt(x, z) > -BLADE_REACH;
}


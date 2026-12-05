import type { Side } from '../world/worldbuilding-types.js';
import type { Vec } from '../world/world-types.js';

/** How a {@link LandPlan} lays out land. Points are `[x, y]` in paces on the ground, `-y` north (`Axes.Plane`). */
export interface LandOptions {
	/** Draws every site, cell and border. Default 0. */
	seed?:number;
	/** Paces across a cell of natural land, a whole number of 4 or more. Default 16. */
	pitch?:number;
	/** Paces a border bends, at most a quarter of `pitch`; 0 leaves the cells' straight sides. Default a quarter of `pitch`, rounded down. */
	warp?:number;
	/** Paces between sites. Default 64. */
	spacing?:number;
	/** What each zone kind is like; a kind not listed is natural land of roughness 1. */
	kinds?:Readonly<Record<string, LandKind>>;
	/** Square paces for each size word a zone may take. Default `tiny` one cell (`pitch` squared), `small` 2048, `medium` 6144, `large` 16384. */
	sizes?:Readonly<Record<string, number>>;
	/** The kind of land no zone holds. Default `wild`. */
	ground?:string;
}

/** A zone kind: natural land, or a grid of streets, blocks and lots. */
export type LandKind = NaturalKind | GridKind;

/** What every zone kind has. */
export interface BaseKind {
	/** How ragged a zone's edge grows, from 0 (round) up. Default 1. */
	roughness?:number;
	/** What it is, in a few words, as a gamemaster's list of kinds says it (`streets, houses and shops in a grid`). */
	help?:string;
	/** The ground facts every site of one must have (`flat`, `coast`), as the host says them ({@link GroundFacts}). */
	needs?:readonly string[];
	/** Levels its land stands above the ground under it, as the host counts heights (a plateau 2, a sunken garden -1); a district's stand above its zone's. Default 0. */
	elevation?:number;
	/**
	 * How its land takes its {@link elevation}: `flat`, all of it at once (a plateau, a keep); `peak`, a level for each
	 * ring of cells in from its edge, the outer ring 1, up to its elevation (a hill), or down for a negative one (a
	 * hollow). Default `flat`.
	 */
	rise?:'flat' | 'peak';
}

export interface NaturalKind extends BaseKind {
	layout?:'natural';
}

/**
 * A zone filled from a grid anchored at its site: a `street` every block, each block `block` lots across and down,
 * each lot `lot` paces across and down. A lot is there only where every pace of its edge is inside the zone,
 * and so every pace within it.
 */
export interface GridKind extends BaseKind {
	layout:'grid';
	/** Paces across a street. */
	street:number;
	/** Lots across and down a block. */
	block:readonly [number, number];
	/** Paces across and down a lot. */
	lot:readonly [number, number];
}

/**
 * A zone to grow: `size` cells' worth from the cells holding its sites (`at`) and its points (`points`), or inside the
 * zone it is a district of (`in`).
 */
export interface ZoneSpec {
	/** The same name again replaces the zone, and its districts with it. */
	name:string;
	kind:string;
	/** A word of {@link LandOptions.sizes}, or square paces. */
	size:string | number;
	/** Site IDs it grows from, one zone from all of them and its `points`. A district without either grows from its parent's middle. */
	at?:number | readonly number[];
	/** Points it grows from, read to the whole pace, each from the cell that holds it, one zone from all of them and its sites: a `tiny` zone of one point holds that point. */
	points?:readonly Vec[];
	/** The zone this is a district of: it grows only over that zone's cells no other district holds. */
	in?:string;
	/** What runs round its edge (`wall`, `fence`), as the host draws it, with gates where roads cross; {@link Border.Cliff}, a sheer step. */
	border?:string;
}

/** A zone as grown: its spec and its cells, which nothing added later moves. */
export interface LandZone extends ZoneSpec {
	cells:readonly number[];
}

/** A road to lay: between two zones or sites (`from`, `to`, by name), over `sites` in order. */
export interface RoadSpec {
	from:string;
	to:string;
	sites:readonly number[];
}

/** A road as laid: a line through its sites' points, with no width; the host draws it as it likes. */
export interface LandRoad extends RoadSpec {
	points:readonly Vec[];
}

/** A rectangle of a plan's ground, `[x, y]` paces at its two corners. */
export interface LandArea {
	min:Vec;
	max:Vec;
}

/** What the host says of its ground at a point: its height, and the facts a kind's `needs` name (`flat`, `woods`, `coast`). */
export interface GroundFacts {
	height:number;
	facts:readonly string[];
}

/** The four squares beside a square of a site lattice, by side, `-y` north. */
export type Neighbors = Readonly<Record<typeof Side.North | typeof Side.East | typeof Side.South | typeof Side.West, number>>;

/** A site of the plan's coarse lattice, which never moves, with the sites beside it. */
export interface LandSite {
	id:number;
	point:Vec;
	neighbors:Neighbors;
}

/** What a pace of land is part of, beyond its zone and lot. */
export const On = { Road: 'road' } as const;
export type On = (typeof On)[keyof typeof On] | (string & {});

/** The {@link ZoneSpec.border} the library knows: `Cliff`, a sheer step at the edge of land a kind's `elevation` raises or sinks. */
export const Border = { Cliff: 'cliff' } as const;

/** What the land is at a point. */
export interface LandSample {
	/** The innermost zone holding it, none in the wild. */
	zone?:string;
	/** The zone's kind, or {@link LandOptions.ground}. */
	kind:string;
	/** The cell of natural land it lies in. */
	cell:number;
	/**
	 * Levels the land stands above the host's own ground there: the {@link BaseKind.elevation} of its zone and of every
	 * zone that zone is a district of (of a `peak` kind, as far as its ring there rises), added up; 0 in the wild. The host adds it to the height its ground has.
	 */
	height:number;
	/** {@link On.Road} on a grid's street. */
	on?:On;
	/** The lot of a grid it lies in, named after its zone and numbered west to east, then north to south (`OakhamLot12`). */
	lot?:string;
}

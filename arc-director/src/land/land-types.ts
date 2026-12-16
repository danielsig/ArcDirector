import { Formation, Travel, type LineFacts, type Repel, type Side } from '../world/worldbuilding-types.js';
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
	kinds?:{ readonly [kind:string]:LandKind };
	/** Square paces for each size word a zone may take. Default `tiny` one cell (`pitch` squared), `small` 2048, `medium` 6144, `large` 16384. */
	sizes?:{ readonly [size:string]:number };
	/** The kind of land no zone holds. Default `wild`. */
	ground?:string;
	/** Paces across a road or a river as the host draws it, an odd number: a lot one runs over takes no fill. Default 1. */
	lineWidth?:number;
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
	/**
	 * What stands on each lot no hand has built on and no road or river runs over (a road along its street does not), in the host's own words for its
	 * things (`House`): one word a lot, picked by the plan's seed, so a word given twice is picked twice as often. None:
	 * its lots stay empty. A host names the thing after its lot (`OakhamLot3House`), so a gamemaster that moves or
	 * removes it builds on that lot by hand.
	 */
	fill?:readonly string[];
	/** What stands on its square in place of a fill, in the same words (`Well`): the lot south-east of the street corner at its site, shared by the zone. */
	square?:string;
	/**
	 * What stands on its lots repels in place of its kind's, tag by tag ({@link SpawnKind.repels}): a town's houses closer
	 * than lone ones. A tag its kind does not repel it still does not.
	 */
	repels?:{ readonly [tag:string]:Repel };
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

/** The two places a line is laid between, `from` and `to`, by name. */
interface LineEnds {
	from:string;
	to:string;
}

/** A road to lay along `points`: the way found for people to walk. */
export interface RoadSpec extends LineEnds {
	on:typeof On.Road;
	points:readonly Vec[];
}

/** A river to lay over `sites`, in order. It runs downhill from `from` to `to`. */
export interface RiverSpec extends LineEnds {
	on:typeof On.River;
	sites:readonly number[];
}

/** A road or a river to lay. */
export type LineSpec = RoadSpec | RiverSpec;

/** A kind of line a plan lays: what it is to those who travel, and the formation that finds its way, where one does ({@link Formation.Walkway}); without one it runs over the plan's sites. */
export interface LineKind extends LineFacts {
	formation?:Formation;
}

/**
 * A line of the plan, with no width, as the host draws it: a road or a river as laid ({@link LaidLine}), or a stretch
 * of a zone's border ({@link BorderLine}).
 */
export type LandLine = LaidLine | BorderLine;

/**
 * A road or a river as laid. A road follows the points found for it, a river the points of its sites. Over a grid zone a road runs along its streets, from where it
 * enters or starts there to where it leaves or ends, and ends on a street; a road from or to a lot (`from` or `to` its
 * name) ends on the street beside it. A river bends as the borders do. Laid again over the zones as they stand whenever one changes. A road across a river is a bridge.
 */
export type LaidLine = LineSpec & { points:readonly Vec[] };

/**
 * A stretch of a zone's border along the edges of its cells, warped as the land is: once round where nothing crosses
 * it, back to its start, and broken where a road crosses, the gate the cell edge it crosses leaves open.
 */
export interface BorderLine {
	on:typeof On.Border;
	/** The zone's {@link ZoneSpec.border} (`wall`, `fence`, `cliff`). */
	border:string;
	zone:string;
	points:readonly Vec[];
}

/** A lot of a grid zone: its paces from its north-west one (`min`) to its south-east one (`max`). */
export interface LandLot extends LandArea {
	/** Its zone's name, `Lot` and its number (`OakhamLot12`), as {@link LandSample.lot} says it. */
	name:string;
	zone:string;
	/** The side of it a street runs along, north or south first; none for a lot inside its block. */
	front?:keyof Neighbors;
	/**
	 * What the host puts on it, a word of its kind's {@link GridKind.fill} or its `square`; none for a kind with none, a
	 * lot built on by hand ({@link LandPlan.setHandBuilt}), or one a road or a river runs over ({@link LandOptions.lineWidth}).
	 */
	fill?:string;
	/** Whether it is its zone's square ({@link GridKind.square}). */
	isSquare?:boolean;
}

/** A rectangle of a plan's ground, `[x, y]` paces at its two corners. */
export interface LandArea {
	min:Vec;
	max:Vec;
}

/** What the host says of its ground at a point: its height, and the facts a kind's `needs` name (`flat`, `woods`, `coast`); `water` where a river may end. */
export interface GroundFacts {
	height:number;
	facts:readonly string[];
}

/** The four squares beside a square of a site lattice, by side, `-y` north. */
export type Neighbors = { readonly [side in typeof Side.North | typeof Side.East | typeof Side.South | typeof Side.West]:number };

/** A site of the plan's coarse lattice, which never moves, with the sites beside it. */
export interface LandSite {
	id:number;
	point:Vec;
	neighbors:Neighbors;
}

/** What a pace of land is part of, beyond its zone and lot (`Road`), and what a {@link LandLine} is. */
export const On = { Road: 'road', River: 'river', Border: 'border' } as const;
export type On = (typeof On)[keyof typeof On] | (string & {});

/** The kinds of line a plan lays, by name ({@link On}). */
export const LINE_KINDS:{ readonly [on:string]:LineKind } = { [On.Road]: { carries: [Travel.Walk], formation: Formation.Walkway }, [On.River]: { carries: [Travel.Boat], stops: [Travel.Walk] } };

/** The ground fact ({@link GroundFacts}) for water: a river may end there, and a walkway goes round it where it can. */
export const WATER = 'water';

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
	/**
	 * The lot of a grid it lies in, named after its zone and numbered west to east, then north to south, as the zone is
	 * first laid (`OakhamLot12`). Laid again, the zone keeps each lot's number by its place in the grid, and numbers the
	 * lots it gains after the last.
	 */
	lot?:string;
}

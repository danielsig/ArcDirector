import type { Compass, Formation, LineFacts, Repel } from '../world/worldbuilding-types.js';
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
	/**
	 * The kinds of line `lay` runs between the places of the plan, by the game's own names (`road`, `river`, `canal`).
	 * A line of a kind not listed is its points and no more: no one moves along it, it stops no one, and it is a pace wide.
	 * A line `spawn` makes in a scene (a wall, a fence, a path in a yard) is a thing kind's `line` instead, with the
	 * same facts ({@link LineFacts}).
	 */
	lines?:{ readonly [kind:string]:LineKind };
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
	needs?:readonly GroundFact[];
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
	 * What stands on each lot no hand has built on and no line runs over (one that keeps to its street does not), in the host's own words for its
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
	/** What runs round its edge (`wall`, `fence`), as the host draws it, open where a line that carries walkers crosses; {@link Border.Cliff}, a sheer step. */
	border?:Border;
}

/** A zone as grown: its spec and its cells, which nothing added later moves. */
export interface LandZone extends ZoneSpec {
	cells:readonly number[];
}

/**
 * A kind of line a plan lays between two places ({@link LandOptions.lines}): what it is to those who travel, how wide
 * it lies (an odd number of paces: a lot it runs over takes no fill), and the formation that finds its way there
 * (straight through its places, unless it says).
 */
export interface LineKind extends LineFacts {
	formation?:Formation;
	/** What it is, in a few words, as a gamemaster's list of line kinds says it (`a paved way, with a gate where it crosses a wall`). */
	help?:string;
}

/**
 * A line of the plan between two places, which the host draws as wide as its kind says. As it is laid
 * ({@link LandPlan.line}), its `points` are the way found for it. As it lies ({@link LandPlan.lines}), one whose kind carries walkers
 * ({@link LineFacts.carries}) runs along the streets of each grid zone it crosses, from where it enters or starts there
 * to where it leaves or ends, and ends on a street; from or to a lot (`from` or `to` its name), it ends on the street
 * beside it. It is laid again over the zones as they stand whenever one changes. Where it crosses a line that stops
 * walkers ({@link LineFacts.stops}), it is the way over.
 */
export interface LaidLine {
	/** Its kind, a name of {@link LandOptions.lines}. */
	kind:string;
	/** The two places it is laid between, by name. */
	from:string;
	to:string;
	points:readonly Vec[];
	/** The name it goes by, a place things are put by or along. */
	name?:string;
}

/**
 * A stretch of a zone's border along the edges of its cells, warped as the land is: once round where nothing crosses
 * it, back to its start, and broken where a line that carries walkers crosses, the way through that the cell edge it
 * crosses leaves open.
 */
export interface BorderLine {
	/** The zone's {@link ZoneSpec.border} (`wall`, `fence`, `cliff`). */
	border:Border;
	zone:string;
	points:readonly Vec[];
}

/** A lot of a grid zone: its paces from its north-west one (`min`) to its south-east one (`max`). */
export interface LandLot extends LandArea {
	/** Its zone's name, `Lot` and its number (`OakhamLot12`), as {@link LandSample.lot} says it. */
	name:string;
	zone:string;
	/** The side of it a street runs along, north or south first; none for a lot inside its block. */
	front?:Compass;
	/**
	 * What the host puts on it, a word of its kind's {@link GridKind.fill} or its `square`; none for a kind with none, a
	 * lot built on by hand ({@link LandPlan.setHandBuilt}), or one a line runs over, as wide as its kind says ({@link LineFacts.width}).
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

/** What the host says of its ground at a point: its height, and the facts a kind's `needs` name (`flat`, `woods`, `coast`); `water` where a line run downhill may end. */
export interface GroundFacts {
	height:number;
	facts:readonly GroundFact[];
}

/** The four squares beside a square of a site lattice, by side, `-y` north. */
export type Neighbors = { readonly [side in Compass]:number };

/** A site of the plan's coarse lattice, which never moves, with the sites beside it. */
export interface LandSite {
	id:number;
	point:Vec;
	neighbors:Neighbors;
}

/**
 * A fact of the ground at a point ({@link GroundFacts.facts}): the game's own words (`flat`, `coast`), and the one the
 * library reads, `Water`: a line run downhill may end there, and a walkway goes round it where it can.
 */
export const GroundFact = { Water: 'water' } as const;
export type GroundFact = (typeof GroundFact)[keyof typeof GroundFact] | (string & {});

/**
 * What runs round a zone's edge ({@link ZoneSpec.border}): the game's own words (`wall`, `fence`), and the one the
 * library knows, `Cliff`, a sheer step at the edge of land a kind's `elevation` raises or sinks.
 */
export const Border = { Cliff: 'cliff' } as const;
export type Border = (typeof Border)[keyof typeof Border] | (string & {});

/** A kind of border a zone may take ({@link LandSurveyOptions.borders}). */
export interface BorderKind {
	/**
	 * What it does, as `zone`'s help says it after `border=` and its name (`runs round its edge, with gates where roads
	 * cross`). Default `runs round its edge`, and of {@link Border.Cliff} `is a sheer step`.
	 */
	help?:string;
}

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
	/** Whether it is on a grid's street. */
	isStreet?:boolean;
	/**
	 * The lot of a grid it lies in, named after its zone and numbered west to east, then north to south, as the zone is
	 * first laid (`OakhamLot12`). Laid again, the zone keeps each lot's number by its place in the grid, and numbers the
	 * lots it gains after the last.
	 */
	lot?:string;
}

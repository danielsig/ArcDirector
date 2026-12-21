import type { Detail, Wording } from './stringifiers.js';
import type { Axes } from '../world/axes.js';
import type { ItemState } from '../world/item-state.js';
import type { Vec } from '../world/world-types.js';
import type { ItemRow } from './carrying.js';

/**
 * One control of a thing as sight tells it: its name (a standing row by its kind too: `law Alarm`), and where it holds
 * a value, that value now in words and what it takes (`3`, `0 to 10`; `2`, `read only`).
 */
export interface SeenControl {
	name:string;
	value?:string;
	takes?:string;
}

// An enum, where `Medium`, `SayTone` and `Feeling` are named-values objects: a game adds to those; this set is closed, the library's own.
/**
 * Which way a seen or heard thing is: the compass clockwise from north, then round the looker clockwise from ahead,
 * then above or below (3D, steeper than 45°), then `Away` where no way can be told. Saves and logs keep the values.
 */
export enum Bearing {
	North = 'north', Northeast = 'northeast', East = 'east', Southeast = 'southeast',
	South = 'south', Southwest = 'southwest', West = 'west', Northwest = 'northwest',
	Ahead = 'ahead', AheadRight = 'ahead_right', Right = 'right', BehindRight = 'behind_right',
	Behind = 'behind', BehindLeft = 'behind_left', Left = 'left', AheadLeft = 'ahead_left',
	Above = 'above', Below = 'below',
	Away = 'away',
}

/**
 * How one seen thing stands to another (`SeenObject.attachMode`), each worded by a row of `RELATIONS`: what is on, in or
 * beneath another, worn or held by it, and two close together that nothing else relates (`near`). A game adds its own
 * (`riding`) with a row in `withStringifiers({ relations })`.
 */
export const Relation = { On: 'on', In: 'in', Under: 'under', Worn: 'worn', Held: 'held', Near: 'near' } as const;
export type Relation = (typeof Relation)[keyof typeof Relation] | (string & {});

/**
 * The groupers sight folds what it sees with, by their row in `GROUPERS`: what stands on, in or with another; three or
 * more far things of a tag; two close together. A game adds its own (`rings`) with a row in `withStringifiers({ groupers })`.
 */
export const Grouping = { Attached: 'attached', Crowds: 'crowds', Pairs: 'pairs' } as const;
export type Grouping = (typeof Grouping)[keyof typeof Grouping] | (string & {});

/**
 * How sight and hearing tell where a thing is: from the one looking (`Relative`, "Mira 12m to your right"), by the
 * compass of the world's axes (`Absolute`, "Mira 12m south"), or both (`Both`, "Mira 12m to your right (south)"). In 3D,
 * a thing more up or down than away is `above you` / `below you` in every mode; `Both` adds its compass ("above you (north)").
 */
export enum BearingMode {
	Relative = 'relative', Absolute = 'absolute', Both = 'both',
}

/**
 * Where a seen thing is from the one looking: how far, how clearly (`SeenObject.clarity`), which way it faces in the
 * looker's own frame (`toLocal`; left out for a thing that does not face, or a looker that does not), and its bearing:
 * from the looker, or by the compass where sight tells bearings so (`withStringifiers({ bearing })`).
 */
export interface Sighting {
	distance:number;
	clarity:number;
	facing?:Vec;
	bearing:Bearing;
}

/** Who looks at a thing, and where it is from them: what words a thing by how far it is. */
export interface DescribeCtx {
	/** The id of the one looking. */
	npcID:string;
	/** How far the thing is from the one looking, in the world's units. */
	distance:number;
	/** Which way the thing is from the one looking. */
	bearing:Bearing;
}

/**
 * One thing a character sees, as the game's `look` hands it to sight (`withSight`): what it is (`id`, `tags`,
 * `kind`), where (`point`, `facing`), what the game says of it (`note`, `doing`, `state`, `hp`) and how well it
 * is made out (`clarity`). Sight words it in a mind's names (`Bram (4/12 hp, chopping) 3 paces ahead`), groups it
 * with others (`Cat1 on DinnerTable2`, `20 trees 20m ahead`) and fills in what it knows itself (`owner`, `carrying`).
 */
export interface SeenObject {
	/** The game's id for it: what a mind names it by (`Bram`, `Oak3`), shown in its own names, never as an id. */
	id:string;
	/** Where it is: its middle, or for a wide thing (a wall, a counter) the part of it nearest the one looking. */
	point:Vec;
	/**
	 * What is so of it until something changes it, each in plain words, no ids, that read after "is": a bridge's
	 * `{ position: 'lowered' }`, a torch's `{ flame: 'out' }`. A mind that finds it changed since it last saw it is told
	 * so, once. What changes all the time (where it stands, what it does) is no state.
	 */
	state?:{ readonly [key:string]:string };
	/** Which way it faces, where it faces at all: what `behind` and `in front of` are told by. */
	facing?:Vec;
	/** What it is, for grouping and watches (`tree`, `character`, `item`): three or more of a tag far off read as a crowd. */
	tags:string[];
	/** How many of it this one row stands for: `3 trees`. Default 1. */
	count?:number;
	/** How much it draws the eye, 0 to 1: what is told first and kept under a limit. Default 0. */
	interesting?:number;
	/** Something to act on (go to, take, open): told by its own name, never folded away. */
	interactable?:boolean;
	/** Whether it can be moved: what cannot (`false`: a well, a wall) is what others are told beside (`Rosa next to a crate`). */
	movable?:boolean;
	/** How much it serves as a landmark, others told from it: 80 a fixed thing, 20 a thing, 10 a character, by default. */
	landmarkTier?:number;
	/**
	 * What it stands to as one phrase, by id: `Cat1` with `attachedTo: 'DinnerTable2'` and `attachMode: 'on'` reads
	 * `Cat1 on DinnerTable2`. Told only where both are made out.
	 */
	attachedTo?:string;
	/** How it stands to what it is `attachedTo`: a {@link Relation}, worded by `Stringifiers.relations`. Default `on`. */
	attachMode?:Relation;
	/** Compound phrase from a reduce hit. Host snapshots omit this. */
	label?:string;
	/**
	 * What sort of thing it is, in one word that tells nothing of which one (`Book`, `Wolf`): seen but not made out, it
	 * goes by this and letters (`BookA`). Left out, a character is a `Figure` and anything else `Something`.
	 */
	kind?:string;
	/** The ids a row that stands for several (a crowd, a reduced phrase) names: those a mind remembers seeing. Sight fills it. */
	claimedIDs?:string[];
	/** Its health, told as `4/12 hp` (the `hp` detail row): a fighter's, where the game shows it. */
	hp?:number;
	/** Its full health, beside `hp`. */
	maxHP?:number;
	/** Extra clause after the name, e.g. `Blade 3m away`. */
	note?:string;
	/**
	 * What it is doing now, in a few words: `firing`, `reviving Bo`. Left out, a character in the director shows the verb it
	 * runs, in that verb's own words (`going to ThingA`). So a sound it makes, being seen, is not told again.
	 */
	doing?:string;
	/** How it looks, in a few words: `looking angry`. Left out, a character shows the feeling it expresses (`withFeelings`). */
	looks?:string;
	/**
	 * Whose it is, in a few words: `yours`, `Bram's`. Left out, sight words what the world's `transfers.getOwner` says, in
	 * the names of the mind it shows it to: `ThingA (yours)` to its owner, `ThingA (Bram's)` to everyone else.
	 */
	owner?:string;
	/**
	 * What it carries, as the one looking knows it (`transfers.canSeeInventoryOf`; by default, one whose kit has `steal`,
	 * within its `getReach(me, 'steal')`): shown (`carrying: Purse, Bread`), and what it may steal from it. Sight fills it
	 * from the world's `getInventory`.
	 */
	carrying?:ItemRow[];
	/** Its controls, each with what it reads now (`heat: 3 (0 to 10), Stoke`), shown after what it is doing. Controls fill it (`withControls`). */
	controls?:readonly SeenControl[];
	/** What its thing holds of the items its controls use up (`2 Pigeon + 1 Paper`, `nothing`), told after them. Controls fill it. */
	holds?:string;
	/** How fully sight tells it: whole (`Sight`, the default), or at a glance (`Glance`: its first few controls by name). Sight sets it. */
	wording?:Wording;
	/** `carrying` as the mind it is shown to reads it (`Sword2 (rusty), Bread x2`), shown in its place. Sight fills it. */
	carryingText?:string;
	/** For an item lying where it is seen, or in what holds it: its type and state, its row's id the thing's `id`. Shown with its state words. */
	item?:{ type:string; state?:ItemState };
	/** Seen from anywhere: past sight's range, and whatever stands between (`getClarity`). A bridge everyone can see. */
	always?:boolean;
	/**
	 * How clearly the one looking makes it out, 0 to 1 (default 1), set by the host's `look`, which has the scene. Lower
	 * it for: distance, darkness, fog / smoke / rain / dust, partial cover (foliage, a crowd, a half wall, a door frame),
	 * glare (facing the sun or a bright lamp), light out of balance across a window (the bright side cannot see into the
	 * dark, the dark side sees out), light from behind it (a silhouette), the edge of the field of view or behind, small
	 * size, camouflage, fast movement, and the looker's state (blinded, waking, drunk, wounded).
	 */
	clarity?:number;
}

/** One irreducible phrase `formatSight` cannot union further. */
export interface SightClause {
	text:string;
	claimedIDs:string[];
	ambient?:boolean;
	/** The characters whose look showed it, where a collective pools what several see. Unset: its mind's voice. */
	knownBy?:string[];
}

export interface Sight {
	/**
	 * The one looking; `up` only when different from the world's up (flight, space, planets); `from`, the body it looks
	 * from where that is another's (a gamemaster's vantage), told as where it looks from.
	 */
	self:{ id:string; point:Vec; facing?:Vec; up?:Vec; from?:string };
	ambient?:string;
	objects:SeenObject[];
}

export interface SightOpts {
	/** What distances are told in (`m`, `pace`): `Door 10m in front of you`. Default `pace`. */
	unitName?:string;
	/** How coarsely distances are told: up to twice this they are whole numbers, past it the nearest 5 (with 2, 3 reads `3` and 7 reads `5`). Default 2. */
	closeness?:number;
	/** Paces beyond which a thing that is no more than glimpsed is told by what it seems to be (`what seems to be a Wolf`). Default 12. */
	farDistance?:number;
	/** Paces within which things are never folded into a crowd (`SightOptions.near.within`). Default 6. */
	nearWithin?:number;
	/** Paces within which two different things that nothing else relates read as one phrase (`Rosa next to a crate`); 0 never pairs them. Default 1.2. */
	clusterFactor?:number;
	/** Rows over `GROUPERS`: a grouper of its own, or its own in place of a stock one. */
	groupers?:{ readonly [grouping:string]:Grouper };
	/** Which groupers fold what it sees into fewer clauses, by their rows. Default: every row. */
	groups?:readonly Grouping[];
	/** Rows over `RELATIONS`: how two things read as one phrase. */
	relations?:{ readonly [relation:string]:string };
	/** Rows over `DETAILS`: what is told of a thing after its name. */
	details?:{ readonly [detail:string]:Detail };
	/** How a tag or a counted thing is made plural (`tree` to `trees`, in `{plural}` and `3 trees 20m ahead`). Default `basicPluralize`. */
	pluralize?:(word:string)=>string;
	/** Leftover distances read as `Door 10 paces from Mira` / `Door 10m from Mira`. */
	fromName?:string;
	/** Skip the ambient sentence (hive merge already kept one). */
	skipAmbient?:boolean;
	/** The world's axes (`checkAxes`), which left, right and the compass are told by. Without them, no bearing is told. */
	axes?:Axes;
	/** How bearings are told. Default `relative`. */
	bearing?:BearingMode;
}

/** What a level-of-detail layer words a far thing by: `DescribeCtx` and how far is far. */
export interface LodCtx extends DescribeCtx {
	/** Beyond this, a thing no more than glimpsed reads as what it seems to be (`what seems to be a Wolf`). */
	farDistance:number;
}

export interface LodLayer {
	id:string;
	enabled?:boolean;
	when:(obj:SeenObject, ctx:LodCtx)=>boolean;
	wrap?:(text:string, obj:SeenObject, ctx:LodCtx)=>string;
}

/**
 * Folds some of what one looking sees into one phrase (`a ring of 9 stones around Altar`); what it leaves goes on to the
 * other groupers. A row of `GROUPERS`, or of a game's `withStringifiers({ groupers })`.
 */
export interface Grouper {
	/** How strongly it claims its things against the others: attached 90, crowds 40, pairs 10. A nearer, tighter group counts for more too. */
	tier:number;
	/** The one group it tells among `things` now, or nothing. Asked again, with what is left, after each group is told. */
	group(things:readonly SeenObject[], look:GrouperCtx):SeenGroup | undefined;
}

/** What a {@link Grouper} tells as one. */
export interface SeenGroup {
	/**
	 * The phrase, with holes sight fills: `{count}` how many it took, `{distance}` and `{where}` the way to `at`, `{name}`
	 * a name the one looking can act on that leads to `at` (`go_to(RingA)`). A hole with nothing to fill it stays as written.
	 */
	text:string;
	/** The things it tells as one; the rest go on to the other groupers. */
	things:readonly SeenObject[];
	/** The one of them `{distance}`, `{where}` and `{name}` lead to. */
	at?:SeenObject;
	/** The word `{name}` is made from: `Ring` gives `RingA`. Default `Group`. */
	kind?:string;
	/**
	 * The one thing the group becomes, worded `text`: it stays in the look for other groupers to fold further (`Bread and
	 * Key in Chest` beside a wall), and is told as any thing is. Left out, `text` is a clause of its own.
	 */
	becomes?:SeenObject;
}

/** What a {@link Grouper} words its group by, as sight words everything else. */
export interface GrouperCtx {
	/** The one looking, where it stands. */
	self:SeenObject;
	/** Whether a thing is within sight's `near.within`, where things are told one by one. */
	isNear:(thing:SeenObject)=>boolean;
	distance:(a:SeenObject, b:SeenObject)=>number;
	/** A thing's name as sight shows it: `Well`, `what seems to be a Wolf`. */
	noun:(thing:SeenObject)=>string;
	/** What follows a thing's name wherever it is named: ` (4/12 hp, foe Blade)`, or nothing. */
	details:(thing:SeenObject)=>string;
	/** The distance from the one looking to a point, as sight words one thing's: `20m`. */
	measure:(point:Vec)=>string;
	/** The direction from the one looking to a point, as sight words one thing's: `in front of you`; nothing without the world's axes. */
	where:(point:Vec)=>string;
	pluralize:(word:string)=>string;
	/** How two things read as one phrase, by relation: `RELATIONS` with the game's rows over them. */
	relations:{ readonly [relation:string]:string };
	/** Paces within which two different things that nothing else relates read as one phrase (`SightOpts.clusterFactor`); 0 never pairs them. */
	clusterFactor:number;
	/** Of two things, the one the other is told by (`Rosa next to a crate`: the crate): the landmark, else the one that stays put, else the farther. */
	groundAndFigure:(a:SeenObject, b:SeenObject)=>{ ground:SeenObject; figure:SeenObject };
}

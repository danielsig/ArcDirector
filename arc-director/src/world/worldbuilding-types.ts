import type { Changes, MapValues } from './MapHistory.js';
import type { StepArg } from '../arc/arc-types.js';
import type { VerbArgMap } from '../arc/stock-verbs.js';
import type { CharacterSpec } from '../director/director-types.js';
import type { JsonValue } from '../json.js';
import type { NameOf, NamingText } from '../character/text-with-ids.js';
import type { GroundFacts, LandArea } from '../land/land-types.js';
import type { LandPlan } from '../land/LandPlan.js';
import type { Outcome, Pose, Shape, Transfer, Vec } from './world-types.js';

/**
 * A side of a place or a thing: a compass side, above or below, the thing's own `front`, `back`, `left` or `right` (by
 * how it faces), or `inside` or `outside` a bend (a wall bent round a corner: `inside` is the corner it holds). A game
 * adds its own ({@link Axes.sides}: a hex's six).
 */
export const Side = { North: 'north', South: 'south', East: 'east', West: 'west', Above: 'above', Below: 'below', Front: 'front', Back: 'back', Left: 'left', Right: 'right', Inside: 'inside', Outside: 'outside' } as const;
export type Side = (typeof Side)[keyof typeof Side] | (string & {});

/** The four compass sides. */
export type Compass = typeof Side.North | typeof Side.East | typeof Side.South | typeof Side.West;

/**
 * The words that turn what is faced, in `spawn`'s `facing`: one at most, and last (`facing=[Well, bit_left]`). `left` and
 * `right` turn a quarter from the way faced, the `bit_` ones an eighth; `away` turns about (`facing=[Well, away]`, its back
 * to the Well). `inward` and `outward` face the middle of a formation, or away from it.
 */
export enum Turn { Left = 'left', Right = 'right', BitLeft = 'bit_left', BitRight = 'bit_right', Away = 'away', Inward = 'inward', Outward = 'outward' }

/** Which way something faces: a unit `forward`, and its `up`. */
export interface Facing {
	forward:Vec;
	/** The world's up; for a `forward` straight up or down, one at right angles to it. None in a world with no up (2D, 1D). */
	up?:Vec;
}

/** What something is placed `against`: a thing (touching it), a side (of the place it is `in`, or the thing it is `from`), or a side of a thing (touching it on that side). */
export interface Against<TEntity> {
	thing?:TEntity;
	side?:Side;
}

/**
 * Where something was asked to go, never in numbers a model would see: `from` a thing, `toward` {@link Side}s and things
 * (their directions averaged), `distance` paces (`spawn(Bench, from=Well, toward=southwest, distance=3)`, the library
 * turns a `toward_amount` into one: half the way to a thing is half its distance from `from`); `by` a thing (beside it,
 * on the side `toward` says), `under` one; or `in` a place or a thing, `against` a side of it or a thing, `on` a thing
 * (`in` may go with `on`, `under` and `by`). The library finds the things named, refuses a name `find` has not, and
 * works out the {@link Spot}; the host's `settle` sees this to correct it by the game's own rules.
 */
export interface Placement<TEntity> {
	from?:TEntity;
	toward?:readonly (Side | TEntity)[];
	distance?:number;
	/** Paces from where the rest land, in the world's axes: one slot of a `count`'s {@link Formation}, already in the spot. */
	offset?:Vec;
	/** A place's id ({@link PlaceRow}), which may be just ground with no entity, or a thing's (a chest). */
	in?:string;
	by?:TEntity;
	under?:TEntity;
	against?:Against<TEntity>;
	on?:TEntity;
	/** The points a kind with a {@link ThingKind.line} runs through, in order. */
	path?:readonly Vec[];
	/** The outline of an area drawn on the map for a kind of ground ({@link ThingLayer.Ground}), closed: the ground it covers is laid, all of it inside. */
	area?:readonly Vec[];
	/** The paces `spawn` was given: apart in a formation, or the size of what a game lays by them. */
	paces?:number;
}

/**
 * Where the library puts one thing, before the game has its say ({@link Worldbuilding.settle}): its pivot `point`, which
 * way it faces when asked, and `slide`, the way toward what it is against, on or by (where it would slide to touch).
 */
export interface Spot<TEntity> {
	/** The name of the one placed: of each of a `count`, its own. */
	id?:string;
	point:Vec;
	facing?:Facing;
	slide?:Vec;
	asked:Placement<TEntity>;
}

/** Where one thing stands once settled, and what was asked of where it goes (a key `in` a chest, to go into its pack). */
export interface Settled<TEntity> extends Pose {
	asked:Placement<TEntity>;
}

/** A change the game made, and how to take it back; without `undo` it stays, whatever else the arc does. */
export interface Made extends Outcome {
	undo?:()=>void;
	/** What its maker is told of it besides its name (`rooms HutHall and HutBedroom`). */
	note?:NamingText;
	/** The name of what it made, where that is not the name it was given: rooms built into a building already there are the building's. */
	id?:string;
	/** The points it was laid through, where those are not the points asked for: a world of cells lays a line through the middles of its cells. */
	path?:readonly Vec[];
}

/** A place the gamemaster may name: a lot, a room, a landmark, with its size in cells where it has one. */
export interface PlaceRow {
	id:string;
	kind:string;
	width?:number;
	depth?:number;
	/** The place it lies in. */
	in?:string;
	/** May the gamemaster build in this place right now? */
	isBuildable?:boolean;
}

/** A place of the ground that no thing of the world stands for (a building's room): its middle, and its cells across and down. */
export interface GroundPlace {
	point:Vec;
	width:number;
	depth:number;
}

/** Of a building, its rooms (`inside`) or the grounds round it (`outside`). */
export enum PlacePart { Inside = 'inside', Outside = 'outside' }

/** A room or open ground the gamemaster digs, `width` by `depth` cells. */
export interface RoomSpec<TEntity> {
	id:string;
	width:number;
	depth:number;
	/** In cells, when the model gave one; else the game's own. */
	height?:number;
	/** Where its middle is, settled. */
	at:Settled<TEntity>;
}

/**
 * A row of the formations ({@link Worldbuilding.getFormations}), by name. How `spawn`'s `count` stand: in a row, round a
 * ring, in ranks, or scattered at random over what they are in or on (round where they are put, with neither); and how
 * a kind with a {@link ThingKind.line} runs: straight through its points (`straight`), finding its way round what is
 * built (`walkway`), or over a land plan's sites, never uphill (`downhill`, there with a land plan). A game adds its own.
 */
export const Formation = { Line: 'line', Circle: 'circle', Block: 'block', Scatter: 'scatter', Straight: 'straight', Walkway: 'walkway', Downhill: 'downhill' } as const;
export type Formation = (typeof Formation)[keyof typeof Formation] | (string & {});

/** What a mind reads of a formation, and the args of `spawn` that only it takes. */
export interface FormationSpec {
	/** What a mind reads beside its name, in a few words. */
	help?:string;
	/** Args of `spawn` that only it takes, as a kind's {@link SpawnKind.params}; they reach it as `ask.args`. */
	args?:VerbArgMap;
	/** What its args mean, said in `spawn`'s help as its own args are. */
	meanings?:{ readonly [arg:string]:string };
}

/** How a count stands: in a row, round a ring, a game's market square. `spawn`'s `formation` offers it by name. */
export interface CountFormation extends FormationSpec {
	type:'count';
	/**
	 * Where each stands, `ask.count` of them or more (the rest are spares for a spot turned down), or why it cannot be,
	 * naming the arg to change. `name` is the reader's name for an id: call it for each character or thing the reason
	 * names, so each mind reads its own name for it (`\`there is no room round ${name(id)}\``).
	 */
	place(ask:FormationAsk, name:NameOf):readonly Pose[] | string;
}

/** How a line finds its way through the places asked for: straight, round what is built, a game's rails. A kind with a `line` names it. */
export interface WayFormation extends FormationSpec {
	type:'way';
	/**
	 * The points it runs through, in order, or why there is no way. `name` is the reader's name for an id: call it for
	 * each character or thing the reason names, so each mind reads its own name for it (`\`no rails reach ${name(id)}\``).
	 */
	run(ask:FormationAsk, name:NameOf):readonly Vec[] | string;
}

/** A place a line is asked through: its point, and its name where it has one. */
export interface AskedPlace {
	point:Vec;
	id?:string;
}

/** Room to stand in: two ways along the ground, and how far each reaches either side of the spot. */
export interface SpotArea {
	ways:[Vec, Vec];
	from:[number, number];
	to:[number, number];
}

/** What a formation is asked. Points are the world's; nothing here is a number a model wrote but `paces` and `args`. */
export interface FormationAsk {
	/** Where the group lands: the spot the placement args name, or the middle of `line`. */
	at:Vec;
	/** The line asked for: what `through` names or `svg` draws, else the line of the thing it is put `by` or `against`, moved out to that side. */
	line?:readonly AskedPlace[];
	/** The top of what they are `on`, the inside of what they are `in`. */
	area?:SpotArea;
	count:number;
	/** `paces` as written; none when unsaid: the formation's own. */
	paces?:number;
	/** The least they stand apart: one's width and what it repels of its own kind. */
	apart:number;
	/** How far one reaches from its middle across the ground, the farthest way. */
	size:number;
	/** The way the group faces (`facing`, `back_to`), where it is told. */
	ahead?:Vec;
	/** The ground's axes, east then north. */
	plane:[Vec, Vec];
	/** The formation's own args, as written. */
	args:{ readonly [arg:string]:StepArg };
	/** Whether the kind may stand on the ground at `point` ({@link ThingKind.fitsOn} over {@link Worldbuilding.getGround}). */
	fits(point:Vec):boolean;
	/** Whether one standing at `pose` keeps what repels it and what it repels ({@link Repel}). */
	isClear(pose:Pose):boolean;
	/** For anything random, so the same step lands the same. */
	seed:number;
}

/** What of a new character `spawn` may vary, each an arg of the same name (`spawn(Villager, role=Baker, carrying={"Bread":3})`). A kind lists the ones it allows. */
export enum PersonaPart { Role = 'role', Traits = 'traits', Backstory = 'backstory', Feeling = 'feeling', Carrying = 'carrying' }

/** What a gamemaster reads beside a kind's name, when the game says more of it. */
export interface SpawnKind {
	help?:string;
	/**
	 * What more `spawn` may say of it, each an optional arg of `spawn` that only this kind takes: `{ age: { kind: 'number',
	 * min: 1, max: 300 }, size: { kind: 'string', names: ['small', 'large'] } }`. The checked values reach the host's `spawn`, and
	 * stay in the journal as written. The verb takes every kind's params as of `withWorldbuilding`: a kind added later needs
	 * it again. A name `spawn` takes itself is no param (`withWorldbuilding` throws), and one name has one kind in all of them.
	 */
	params?:VerbArgMap;
	/** What its params mean, said in `spawn`'s help as its own args are: `{ size: 'how tall it grows' }`. */
	meanings?:{ readonly [param:string]:string };
	/** Whole `spawn` calls shown with `spawn`'s own. One that several kinds give is shown once. */
	examples?:readonly string[];
	/**
	 * What one of it is made of, before it is made (`WorldGeometry.getShapes` answers once it is), in its own axes as it
	 * faces. A function when each one differs (a house planned from its name and the way it will face, sized to the place
	 * it is put `in`); given no `facing`, it faces forward. Default: a box by what it is.
	 */
	shapes?:readonly Shape[] | ((id:string, params:{ readonly [arg:string]:StepArg }, within?:string, facing?:Vec)=>readonly Shape[]);
	/**
	 * What it counts as to what repels things ({@link SpawnKind.repels}), besides its kind's name and `character` or
	 * `landmark`. Kind names and tags are one set of words.
	 */
	tags?:string[];
	/**
	 * What it keeps off, by tag ({@link Repel}): `{ building: 5 }`. `spawn`, `move` and `copy` put nothing with the tag
	 * within it, nor it where it would take one in; a formation or a scatter of it spreads to keep it.
	 */
	repels?:{ readonly [tag:string]:Repel };
	/** The most one `spawn` makes of it: a higher `count` is cut to it, and its maker told so. */
	maxCount?:number;
	/** What the gamemaster that spawned it is told once, in its next thought (`Lights are costly to draw: place few, spread apart.`). */
	afterSpawn?:string;
	/**
	 * What `spawn` may say of each one it adds: of a character, its `role` and `traits` (its identity), a `backstory` (a
	 * pinned memory), a `feeling` (`withFeelings`); of a character or a thing that holds things (a chest), what it is
	 * `carrying` (made from nothing, `withWorld` transfers). Any other is left out, and its maker told so; `carrying` is
	 * refused.
	 */
	varies?:readonly PersonaPart[];
	/**
	 * How it runs, or a count of it stands, when `spawn` names no formation ({@link Worldbuilding.getFormations}). Default:
	 * `straight` for a kind with a `line`; else `line` along a line asked by `through` or `svg`, `scatter` with none.
	 */
	formation?:Formation;
}

/** Whether one of `kind` called `id` at `pose`, made as `params` say, keeps what repels it and what it repels ({@link Repel}). */
export type IsClear = (kind:string, id:string, pose:Pose, params?:{ readonly [arg:string]:StepArg })=>boolean;

/**
 * Paces a thing keeps what has a tag off, edge to edge on their shapes: all round, or only out from `sides` of it, as
 * wide as it is (the way through a gate: `{ paces: 2, sides: ['front', 'back'] }`). A pair is refused where either one's
 * repel of the other's tags is not kept, and touching at exactly the paces is kept. Only a repel by sides keeps it off
 * what it is put `against`, `on` or `under`. What it is put `in` counts as the box round it, and keeps every repel: a
 * kind that repels `building` stands in no building. A thing the library slides to the nearest spot that keeps it, or refuses.
 */
export type Repel = number | { paces:number; sides:readonly Side[] };

/** Something the game put down itself, as repelling goes ({@link Worldbuilding.getStanding}). */
export interface Standing extends Pose {
	shapes:readonly Shape[];
	tags:readonly string[];
	repels?:{ readonly [tag:string]:Repel };
	/** Its name, where it has one: the library drops one it made itself, and one being moved. */
	id?:string;
}

/**
 * A kind of thing `spawn` puts down (`Oven`, `Chest`, `Torch`). A game adds its own half by extending it, and tells things
 * apart there: an opening (door, window, gate, mine entrance) is a kind like any other, placed `in` a room `against` a side,
 * with the place it leads to a param of its own: `spawn(MineEntrance, in=Hillside, against=east, to=Mine)`.
 * `interface DemoKind extends ThingKind { opening?:boolean; meshID:string }`, declared `params: { to: 'id?' }`.
 * A thing spawned `in` a place without `as` is named after both: `BakeryWindow1`, `BakeryWindow2`.
 */
export interface ThingKind extends SpawnKind {
	type:'thing';
	/**
	 * Set when it runs along a line (a wall, a fence, a path, a road, a river, a trench): it takes `through` and `svg`,
	 * runs as its `formation` finds its way (straight unless it says), or as drawn, and the host gets `asked.path`. What
	 * the line is to those who travel is said in its row and in its maker's sight, and the library's own way-finding reads
	 * it; what stops a body is still the game's. This is a line `spawn` makes in a scene; the long lines `lay` runs
	 * between the zones of a land plan are `LandOptions.lines`, with the same facts.
	 */
	line?:LineFacts;
	/** Set when it does not stand on the ground as most things do: it is laid as the ground itself, or set in a wall. */
	layer?:ThingLayer;
	/**
	 * Whether it may stand on `ground`, a word {@link Worldbuilding.getGround} answers (`ground !== 'water'`). Where `spawn`,
	 * `move` or `copy` puts some of it on ground this refuses, the step still stands, and its maker is told how much and
	 * where (`made ShoreWall (9 of its 27 paces are on water, at its northeast end)`). Default: any ground.
	 */
	fitsOn?:(ground:string)=>boolean;
}

/** The ground under a character standing there, as a change of it is weighed ({@link Worldbuilding.isReshaped}). */
export interface StandingGround {
	/** As {@link Worldbuilding.getGround} words it. */
	ground:string;
	/** As {@link Worldbuilding.getGroundFacts} counts it; 0 without. */
	height:number;
	/** As {@link Worldbuilding.canStandOn} says; true without. */
	canStand:boolean;
}

/** A way of travel: on foot, one of the game's own (`'boat'`, `'cart'`, `'wing'`), or all of them. */
export const Travel = { Walk: 'walk', All: 'all' } as const;
export type Travel = (typeof Travel)[keyof typeof Travel] | (string & {});

/** What a kind that runs along a line is to those who travel: a thing's (`ThingKind.line`) or a land plan's (`LandOptions.lines`). */
export interface LineFacts {
	/** Who moves along it: `[Travel.Walk]` for a road, `['boat']` for a river. None: no one (a wall). */
	carries?:readonly Travel[];
	/** Whom it stops from crossing: `[Travel.Walk]` for a river or a trench, `[Travel.All]` for a wall. None: no one (a road). */
	stops?:readonly Travel[];
	/** How wide it lies across its line, in paces: what is put beside or along it stands clear of that. 1 unless said. */
	width?:number;
}

/** Whether `who` is among `travels` (a line's `carries` or `stops`): named there, or all are. */
export function hasTravel(travels:readonly Travel[] | undefined, who:Travel):boolean {
	return !!travels?.some((one) => one === who || one === Travel.All);
}

/** Where a kind of thing lies, when not on the ground ({@link ThingKind.layer}). */
export enum ThingLayer {
	/** Laid as the ground itself (a pond, sand, paving). Things stand on it, and nothing cuts through it. */
	Ground = 'ground',
	/** Set in a wall (a door, a window, a gate). Moved against a side of a place, it goes in that wall, not inside. */
	Wall = 'wall',
}

/**
 * A kind of character `spawn` puts down (`Villager`, `Wolf`): the host makes its body, the library adds the character from
 * the rest. Its `mind`'s `rethinkInterval` is 0 unless it sets one (`mind: { rethinkInterval: 10 }` for a guard): what
 * happens to it wakes it, not the rethink timer.
 */
export interface CharacterKind<TEntity = unknown> extends CharacterSpec<TEntity>, SpawnKind {
	type:'character';
}

/**
 * Who a character is inside, apart from its body (`spawn(Villager, like=Gossip)`): traits, temperament, goals, a
 * backstory, laws. Laid over its kind's spec, and under what `spawn` itself writes.
 */
export interface CharacterTemplate<TEntity = unknown> extends CharacterSpec<TEntity> {
	/** What it is like, in a few words: its row where the templates are listed (`talks first, knows everyone's business`). */
	help?:string;
}

/** One change a gamemaster made, as it was applied: its verb, its args with the IDs it made, and its seed. */
export interface BuildStep {
	verb:string;
	args:{ [arg:string]:JsonValue };
	seed:number;
	/** Its place in the order every step was made in, kept through a save: what a commit of the map's history marks. */
	serial:number;
	/** Where each thing it put down stood once settled, in the order made: a replay puts them there again, asking nothing. */
	poses?:Pose[];
	/** The points it runs through ({@link Placement.path}), as worked out: a replay asks nothing. */
	path?:Vec[];
	/** How a thing it moved stood before: where `move(thing, back=true)` puts it. */
	was?:Pose;
	/** The sites a zone grows from, by ID. Kept as worked out, so a replay works out nothing. */
	sites?:number[];
	/** The points of the land plan a zone grows from besides its sites, or a line of the land runs along. Kept as worked out, for a replay. */
	points?:Vec[];
	/**
	 * Who made it, where another feature carried it out (`Feature.changeMade`): a load runs it again through its verb, as
	 * that runner.
	 */
	by?:string;
	/** What it did, as its maker's conversation says it, where another feature carried it out (`Change.act`). */
	act?:string;
	/** What it sets, by a key, where another feature carried it out (`Change.sets`): a save keeps only the last. */
	sets?:string;
}

/**
 * What a game lets a gamemaster build in its world (`withWorldbuilding`): places to name and kinds to put down. All of it
 * optional: a verb is there for each callback the game gives (`spawn` needs `spawn` and `getKinds`). Things are named,
 * never numbered: the library works out where each goes from its {@link Placement} and the things' shapes, `settle` lets the game correct it, and `spawn`, `move`, `copy` and `dig` get
 * the pose that stands. Every change is journaled and replayed on load, but for what `isSavedByGame` says the game saves
 * itself.
 */
export interface Worldbuilding<TEntity = unknown> {
	/** The places the gamemaster may name and build in: what `in=` names. Read only. */
	getPlaces?():readonly PlaceRow[];
	/**
	 * The place of the ground called `name` that no thing of the world stands for (a building's room, `HutBedroom`): every
	 * placement arg finds it as a thing, the rectangle it covers. None for any other name. Not listed to the gamemaster:
	 * what made it says its name.
	 */
	getGroundPlace?(name:string):GroundPlace | undefined;
	/** The names {@link getGroundPlace} answers for, as the world stands: what is judged reachable (`withReachability`). */
	getGroundPlaces?():readonly string[];
	/**
	 * What the ground is at `point` (`meadow`, `woods`), as a row says it; none off the map. With it, a net of named spots
	 * lies over the ground (`Spot12`), landmarks and places like any other: whoever builds is shown the one it looks from, the
	 * one ahead, and what is next to each.
	 */
	getGround?(point:Vec):string | undefined;
	/**
	 * Whether character `who` can stand on `ground`, as {@link getGround} words it: a change that takes that from one
	 * standing there reshapes the ground under them, which the judges of a reply are told. Default: any ground.
	 */
	canStandOn?(ground:string, who:string):boolean;
	/**
	 * Whether the ground under character `who` is another shape `after` a change than `before`, so the judges of a reply
	 * are told: a game with smooth heights may let a small dent pass. Default: its height, or whether it can stand there,
	 * changed.
	 */
	isReshaped?(before:StandingGround, after:StandingGround, who:string):boolean;
	/**
	 * What the ground is at `point` to the land plan: its height in levels as the host counts them, and the facts
	 * a land kind's `needs` name (`flat`, `coast`), each said as a landmark's line says it (`Pin3 (flat, woods, level 2)`).
	 */
	getGroundFacts?(point:Vec):GroundFacts;
	/**
	 * The land plan changed in `area` (the plan's `[x, y]` paces, `-y` north): read it again there (`plan.at` per tile,
	 * `plan.lines(area)`, `plan.lots(area)`) and draw what it says, and the ground as it was where it no longer says anything:
	 * each lot's `fill` its own thing where `isClear` says it keeps what repels, and none where a lot has none. With it and
	 * the director's `land` option, a gamemaster lays out zones and the lines between them.
	 */
	land?(area:LandArea, plan:LandPlan, isClear:IsClear):Outcome;
	/** What `spawn` may put down, by name: a thing, or a character, whose spec is the library half of it. */
	getKinds?():{ readonly [name:string]:CharacterKind<TEntity> | ThingKind };
	/**
	 * The game's own formations, by name, laid over the library's: one with a stock name replaces it (rows on a hex grid).
	 * `spawn`'s `formation` offers those that place a count; a kind's {@link SpawnKind.formation} names any. Read as
	 * `withWorldbuilding` installs.
	 */
	getFormations?():{ readonly [name:string]:CountFormation | WayFormation };
	/** Who a character of any kind may be inside, by name: what `spawn`'s `like` picks. */
	getTemplates?():{ readonly [name:string]:CharacterTemplate<TEntity> };
	/**
	 * Where one thing of `step` really goes, by the game's own rules, when the library's `spot` is not it: a `Pose` (on
	 * a table's free corner, out of a wall, on the slope's ground), or why it cannot go there; nothing, and the spot stands
	 * (facing as asked). Asked again of each spot the library slides a thing to, to keep what repels ({@link Repel}), so
	 * it answers for that spot alone. Asked live only: a replay puts it where it settled. `name` is the reader's name for
	 * an id: call it for each character or thing the reason names, so each mind reads its own name for it
	 * (`\`${name(spot.id)} would stand in the river\``).
	 */
	settle?(spot:Spot<TEntity>, name:NameOf, step:BuildStep):Pose | string | undefined;
	/**
	 * What the game itself put down within `reach` paces of `point` that repels, or is repelled by, what is placed
	 * ({@link Repel}): its walls, doors and houses drawn by a map or a land plan, by their names where they have them.
	 */
	getStanding?(point:Vec, reach:number):readonly Standing[];
	/**
	 * A `kind` called `id` at `at`: a thing, or a character's body. `seed`: for anything the game randomizes, so a replay
	 * makes the same. `params`: the kind's own, as checked ({@link SpawnKind.params}); only the ones written.
	 */
	spawn?(kind:string, id:string, at:Settled<TEntity>, seed:number, params:{ readonly [param:string]:StepArg }):Made;
	/**
	 * `thing` is a name, as in a {@link Transfer}: one in a pack is no entity of its own (`find` gives its holder). `size`:
	 * remade `width` by `depth` cells (`move(Mill, width=8, depth=6)`), asked only of a place with a size ({@link PlaceRow}).
	 */
	move?(thing:string, at:Settled<TEntity>, size?:{ width:number; depth:number }):Made;
	/** A copy of `thing`, with its contents, called `as`. */
	copy?(thing:string, as:string, at:Settled<TEntity>, seed:number):Made;
	/** Take `thing` away: a thing, or a character's body (the library removes the character once its body is gone). */
	remove?(thing:string):Made;
	/** Dig a room or open ground. */
	dig?(room:RoomSpec<TEntity>, seed:number):Made;
	/** Lay out all the furniture of each of `places` anew by `seed` (a building, or a room of one): of a building only its `part` when given. */
	furnish?(places:readonly string[], seed:number, part?:PlacePart):Made;
	/** Take the furniture out of each of `places` (a building, or a room of one) but for the kinds in `except`: all of it when it is empty. */
	clear?(places:readonly string[], except:readonly string[]):Made;
	/**
	 * Once after a tick that changed anything, and after a load's replay: rebuild meshes, routes and light. What it gives,
	 * what changed by the game's own keys, the library keeps as the map's history ({@link MapHistory}), which a reset goes
	 * back through with {@link apply}.
	 */
	commit?():Changes | void;
	/** These keys set to these values (`null`: gone), as they were at a commit, or why they cannot be. */
	apply?(values:MapValues):Outcome;
	/** Whether the game's own save already holds what `step` made. Default false: a load replays every step. */
	isSavedByGame?(step:BuildStep):boolean;
}

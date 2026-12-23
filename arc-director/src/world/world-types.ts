import type { NameOf, NamingText } from '../character/text-with-ids.js';
import type { ExprVal } from '../expr/expr-types.js';
import type { Inventory, ItemRow } from '../perception/carrying.js';
import type { ItemState } from './item-state.js';
import type { Axes } from './axes.js';
import type { Deal } from './deal.js';
import type { ValueSpec } from './value-spec.js';
import type { Made } from './worldbuilding-types.js';
import type { JsonValue } from '../json.js';

/**
 * A position or a direction in world space, as many numbers as the game has dimensions (1D, 2D, 3D); the
 * game uses the same count everywhere. Units are the game's own; ArcDirector only compares and adds them.
 * A position is always called `point`; a direction is named for where it points (`facing`, `up`) and is a
 * unit vector. Which way is which: the world's {@link Axes}.
 */
export type Vec = number[];

/**
 * Where a character or thing is and, if it faces, which way. Its right hand is told from `facing` and `up` in the
 * world's {@link Axes}' handedness.
 */
export interface Pose {
	/** Where it is: its middle. */
	point:Vec;
	/** Unit direction it faces. Leave out for things that do not face. */
	facing?:Vec;
	/** Unit direction of its up, only when different from the world's up (flight, space, planets). */
	up?:Vec;
	/**
	 * Its radius: distance, nearness and reach measure edge to edge (between middles, less both sizes). A house, a
	 * pond or a vendor behind a counter is reached at its edge, not its middle. Default 0.
	 */
	size?:number;
}

/**
 * One part of a thing's shape ({@link WorldGeometry.getShapes}), in the thing's own axes as it faces at rest: `center`
 * from its pivot ({@link Pose.point}), and the part's own `facing` and `up` where it is turned within the thing.
 */
export interface ShapePart {
	center?:Vec;
	facing?:Vec;
	up?:Vec;
}

/** A box, `extent` its full size along each axis. */
export interface BoxShape extends ShapePart {
	type:'box';
	extent:Vec;
}

export interface SphereShape extends ShapePart {
	type:'sphere';
	radius:number;
}

/** What a thing is made of, part by part, for what is put against, on, under, by or in it. */
export type Shape = BoxShape | SphereShape;

/**
 * What `getClarity` and `castRay` are asked about: the library asks `Medium.Light` (sight), `Medium.Sound` (hearing) and
 * `Medium.Solid` (the ground a placed thing stands on, cast straight down). A game asks its own for its own verbs
 * (`'smell'`), and its `getClarity` answers them too.
 */
export const Medium = { Light: 'light', Sound: 'sound', Solid: 'solid' } as const;
export type Medium = (typeof Medium)[keyof typeof Medium] | (string & {});

/** What `getPassage` says of a step it lets through, or of one something stops for now. */
export interface Passage {
	/**
	 * How many times its length the step costs. Default 1, and never less, so the search stays exact; raise it to
	 * route around crowds or rough ground.
	 */
	weight?:number;
	/**
	 * What stops this step right now, for this character (`(name) => \`${name(door)} is locked — you carry ${name(key)}\``).
	 * The search avoids it; with no open way, the move fails naming each blocker that leads there, cheapest first. The
	 * search tells blockers apart by this value, a function by identity: give back the same one for the same blocker,
	 * and it is called only when a failure is shown, so what it looks up to name things costs nothing while searching.
	 */
	blocked?:NamingText;
	/** The character or thing that blocks it, when one does (a foe's wall): a failed move lists it in `blockedBy`. */
	by?:string;
}

/** What the world says to a command. */
export interface Outcome {
	/** Done, or refused. */
	ok:boolean;
	/** Why, in words the agent can act on, naming by id: `(name) => \`${name(chest)} is locked\``, "no room". */
	reason?:NamingText;
}

/** What the world says to an item's state set ({@link HostWorld.setItemState}). */
export interface ItemOutcome extends Outcome {
	/** The id of the changed item: a new one where it left a stack. */
	itemID?:string;
}

const LINED_UP = 'made of square tiles that line up north to south and east to west';
/** How tiles change a shape: it says that what would look broken elsewhere is right here. */
const BLOCKY = 'A curve or a slant of tiles is a staircase of whole ones, and a small circle comes out boxy, with straight sides: that is as round as it gets and nothing to mend.';

/**
 * Which parts of the world are made of square tiles ({@link WorldGeometry.tiling}). Each value is the very text that
 * builders and judges are told, so a game can write its own text in place of one of these.
 */
export const Tiling = {
	/** Only the land is tiles. Walls, buildings and things stand anywhere, at any angle. */
	Land: `The land of this world is ${LINED_UP}; walls, buildings and things stand anywhere on it, at any angle. ${BLOCKY}`,
	/** The land, walls and buildings are tiles. Things stand anywhere. */
	Structures: `The land, walls and buildings of this world are ${LINED_UP}; things stand anywhere. ${BLOCKY}`,
	/** Everything is tiles: things stand on whole tiles too. */
	All: `Everything in this world is ${LINED_UP}, and things stand on whole tiles. ${BLOCKY}`,
} as const;
export type Tiling = (typeof Tiling)[keyof typeof Tiling] | (string & {});

/** What a {@link Transfer} does with its thing, and so which of `from` and `to` it has. */
export enum TransferKind {
	/**
	 * From `from` to `to`, at least one of them given; the one left out is the ground. With no `to` it is put down
	 * where `from` is, or, in an offer's dry run, goes to a taker not known yet.
	 */
	Move = 'move',
	/** Made from nothing, for `to`: a quest's escrowed reward paid out, what a recipe makes. No `from`. */
	Make = 'make',
	/** Taken from `from` into nothing: a quest's escrowed reward set aside, a copy used up, what a recipe spends. No `to`. */
	Destroy = 'destroy',
}

/**
 * One thing changing hands: picked up, put down, given, paid, traded or stolen. A thing is whatever the game lets
 * move: an item, gold, a house (its owner, `WorldTransfers.getOwner`), a promise of work. What each name means is the
 * game's call.
 */
export interface Transfer<TEntity> {
	/**
	 * The verb that moves it, which says who acts: `pick_up`, `drop`, `give`, `offer`, `steal` (`withStealing`),
	 * `transfer` (a gamemaster's), `consume` (a copy an item behavior used up), `make` (a recipe's), `enter` and `leave`
	 * (a character getting in and out of a holder, {@link WorldTransfers.getHolder}), `move` (a gamemaster putting one in
	 * or taking one out), or the game's own (`sit`).
	 */
	verb:string;
	/** What it does with the thing. Left out: {@link TransferKind.Move}. */
	kind?:TransferKind;
	/**
	 * The item type (or gold, a house, …), by the name minds use. Which one is meant, without {@link itemID}, is the game's
	 * call. A character getting in or out of a holder is its id.
	 */
	thing:string;
	/** Which item moves, by the id of its row (`ItemRow.id`), where a mind's words named one. Omitted: any of `thing` that `from` holds. */
	itemID?:string;
	/** The values of an item a {@link TransferKind.Make} makes. Omitted: its type's start values. */
	state?:ItemState;
	/**
	 * What holds it now: a character, a chest, or the thing itself where it lies. For `pick_up`, the holder the model
	 * named, else the one the character sees it in, else `find(thing)`. A {@link TransferKind.Make} has none, a
	 * {@link TransferKind.Destroy} always one.
	 */
	from?:TEntity;
	/**
	 * Who or what holds it after: a character, or a chest it is put in. A {@link TransferKind.Make} always has one, a
	 * {@link TransferKind.Destroy} none.
	 */
	to?:TEntity;
	/** How many. Default 1. */
	quantity?:number;
}

/**
 * Tags that mean the same to every part of the library, in every sight row. A host adds any others it likes; these it
 * should not use for anything else.
 */
export const RESERVED_TAGS = {
	/** Carried and picked up. */
	item: 'item',
	/** Fixed in place: what other things are placed relative to. */
	landmark: 'landmark',
	/** Someone who acts: listed first in sight, and never what other things are placed relative to. */
	character: 'character',
} as const;

/** What `castRay` hits: how far along the line, and whatever else the game wants handed back to its `getClarity`. */
export interface RayHit {
	distance:number;
}

/**
 * Where things are, and what stands between them: unlocks the watch geometry (`distance`, `nearby`, `isFacing`,
 * `isLeft` / `isRight`, `manhattan`, …), sight's bearings, hearing, and with `castRay` / `getClarity` what sight
 * sees, what sounds are muffled and the watch function `hasSightline`. `routes` and `transfers` need it. A
 * talk-only game leaves it out.
 */
export interface WorldGeometry<TEntity, THit extends RayHit = RayHit> {
	/** Which way is which: a preset such as `Axes.Unity` or `Axes.Plane`, or the game's own. Checked as the world is wired. */
	axes:Axes;
	/**
	 * How the world is laid out, when it is not free-form. Builders and judges are told this text, so they accept the
	 * shapes it gives: a {@link Tiling}, or the game's own words (`'The land is the round outside of small planets.'`).
	 * When left out, they are told nothing.
	 */
	tiling?:Tiling;
	/**
	 * Where `entity` is now. `from`: who is going there, so a thing spread over many cells (a forest, a wall) can answer
	 * with its part nearest them; ignore it for a thing in one place.
	 * @returns `undefined` when it has no place right now.
	 */
	getPose(entity:TEntity, from?:TEntity):Pose | undefined;
	/** How near counts as near in watches (`nearby(me)`, `isNear(me, Well)` without a radius) and for `isBy`. Default: no limit. */
	nearRadius?:number;
	/**
	 * What `entity` is made of, around its pivot, as it is now (a door on its hinge): asked only when something is put
	 * against, on, under, by or in it, never cached. Left out, or none: a box by what it is and the crowd's spacing.
	 */
	getShapes?(entity:TEntity):readonly Shape[] | undefined;
	/**
	 * The first thing in the way of `what` (a {@link Medium}) going straight from `a` to `b` now, point to point as
	 * engines cast (`Physics.Linecast`, `LineTraceSingleByChannel`); `undefined` when nothing is. The library reads
	 * only `distance` and hands the hit to `getClarity`, so each line is cast once. A line that starts or ends inside
	 * something that stops `what` (a wall cell, a cell a thin wall's board runs through) is hit there. Inside is the
	 * game's call, with heights where it has them: a guard on a wall's walkway stands on its floor, not in it, so a 2D
	 * game whose tiles have heights tests the line in 3D. Nothing standing at `a` or `b` is in the way: no one hides
	 * themselves, or the one looking.
	 */
	castRay?(what:Medium, a:Vec, b:Vec):THit | undefined;
	/**
	 * How clearly `what` (a {@link Medium}) goes straight from `a` to `b` now: 1 clear, 0 blocked, between for fog or
	 * a half-shut door; anything above 0 passes. With `castRay`, asked only on a hit, with that `hit` (light
	 * through glass: cast on from the hit); without, asked for every line, inside and at the ends as `castRay` says.
	 * Without either, nothing stops sight or sound; with `castRay` alone, whatever it hits stops them.
	 */
	getClarity?(what:Medium, a:Vec, b:Vec, hit?:THit):number;
	/**
	 * How far `character` reaches, edge to edge ({@link Pose.size}), to act on something and to count as there. Only
	 * about the reacher: a big target says so by its own `size`. Sight's roster marks who is `(in reach)`, or
	 * `(in reach, no clear shot)` where light does not pass (`getClarity`), a move stops this close, and by default a thief
	 * sees what others carry within `getReach(me, 'steal')` (`transfers.canSeeInventoryOf`).
	 * @param using Reach for what: an item it uses (`'Sword'`, a verb's `with`) or a verb (`'steal'`, `'go_to'`).
	 * Left out, bare-handed: or, as the game sees it, with what it holds now.
	 * @returns A distance. Default 1.
	 */
	getReach?(character:TEntity, using?:string):number;
}

/** What {@link WorldRoutes.getApproach} answers, besides a reason (refused). */
export class Approach {
	/** Go there first, then act: the same as answering nothing. */
	public static readonly GoTo:undefined = undefined;
	/**
	 * Act from where the runner is, going nowhere: its verb is tried there, its own checks deciding. A step that only goes
	 * (`go_to`, `follow`) is done only where it is there already.
	 */
	public static readonly FromHere:unique symbol = Symbol('from here');

	private constructor() {}
}

/** A step about to go to whom or where it acts on, as {@link WorldRoutes.getApproach} is asked of it. */
export interface ApproachAsk {
	/** Who would go, by id. */
	runner:string;
	/** The verb of the step: `go_to`, `give`, `say`. */
	verb:string;
	/** Whom or what it would go to, by id: one, or each of a group; none for a point, or going away (`flee`). */
	to?:string | readonly string[];
	/** The point it would go to, where it goes to one (`wander`, `flee`). */
	point?:Vec;
	/** How far, edge to edge in a straight line, from where the world stands them (to the farthest of a group); none where it stands one nowhere. */
	distance?:number;
}

/**
 * Moving: unlocks `go_to`, `follow`, `wander`, crowd formations, `pathDistance` / `isReachable` and `goTo`.
 * Given whole or not at all. `TPoint` is the game's own point, a `Vec` with its own fields (a cell that knows its
 * tile, a waypoint its links); the hooks get back exactly the points `createAt` and `getNeighbors` made, never copies.
 */
export interface WorldRoutes<TEntity, TPoint extends Vec = Vec> {
	/**
	 * A new point of this graph at `pos`, at its very coordinates (never moved to a node): on a grid, a point that
	 * knows the tile it is on; on a mesh, a point at that spot. Where a route starts, and where it ends on a goal's own
	 * point. Never a lookup of the nearest point the graph already has: `getNeighbors` links it in.
	 * Default: `pos` itself, for a game whose points are plain `Vec`s.
	 */
	createAt?(pos:Vec):TPoint;
	/**
	 * The points one step from `point`, which may be one `createAt` just made: a grid's cells around the one it is on,
	 * the points of the navmesh polygon it lies in, the waypoints in sight of it. The shape of the world alone, the
	 * same for everyone, and only points someone can step to; `getPassage` says which steps are open, and to whom.
	 */
	getNeighbors(point:TPoint):TPoint[];
	/**
	 * The step `who` (its size, what it carries) takes from `from` to its neighbor `to` now, asked the way it is
	 * walked: a ledge one may drop off but not climb answers each way differently. Nothing standing at `from` stops it.
	 * @returns `{ weight? }` when open, `{ blocked, by? }` when something stops it for now, `undefined` when it never
	 * gets through. Without it, every step is open, at weight 1.
	 */
	getPassage?(who:TEntity, from:TPoint, to:TPoint):Passage | undefined;
	/**
	 * Move `character` toward `point`. Called every tick while a character moves, with the next waypoint. The game
	 * owns speed, collisions, animation, and how close counts as there.
	 * @param point A position, not a direction.
	 * @returns Whether the character is at `point` by the motor's own measure; that sends it on to the next waypoint.
	 */
	steerToward(character:TEntity, point:Vec):boolean;
	/** `character` stands still: it has arrived, or its move ended. */
	stop(character:TEntity):void;
	/**
	 * What goes when `character` goes: the cart it drives, the horse it rides, the carriage its harnessed horses pull.
	 * While it names one, a move is that ride's (its pose, `getPassage`, `steerToward`, `stop`) and `character` stays in
	 * it, its reach its own; where the ride cannot get there, it goes as near as it can, then `character` gets out (a
	 * `leave` the game may refuse, failing the move) and walks on. Nothing (a passenger, one on foot): it goes itself,
	 * getting out of what holds it first. Default: nothing.
	 */
	getRide?(character:TEntity):TEntity | undefined;
	/**
	 * How a step gets to whom or where it acts on, asked once each time it would go there (`go_to`, a `give` or a `say`
	 * to someone out of reach, a group's), before any route is looked for: {@link Approach.GoTo} (or nothing), to go there
	 * first; {@link Approach.FromHere}, to act from where it is, the verb's own checks deciding (a line out of earshot fails
	 * as it would, a `go_to` is done only where it is there already); or why not, in the game's own words, the step
	 * failing with it and a reply that opens with it sent back. `name` is the reader's name for an id. Default: it goes there.
	 * `getApproach: ({ verb, to, distance }, name) => verb === 'go_to' || (distance ?? 0) <= 40 ? Approach.GoTo : verb === 'say' ? Approach.FromHere : \`${name(String(to))} is too far to bother\``.
	 */
	getApproach?(ask:ApproachAsk, name:NameOf):string | typeof Approach.FromHere | typeof Approach.GoTo;
}

/**
 * Things changing hands: unlocks `pick_up`, `drop`, `give`, `offer` and `steal` (`withStealing`), and with
 * {@link getHolder} `enter` and `leave`. Given whole or not at all, `getHolder` aside.
 */
export interface WorldTransfers<TEntity> {
	/**
	 * Why `move` cannot happen, or nothing when it can: the game's rules for what may change hands, such as who owns
	 * a house, a locked chest, or a full pack; `move.verb` is `steal` for a theft, for the game's own rules on that.
	 * Every move is checked just before it is made, so the world already holds the moves before it in its `deal`. An
	 * offer is checked when it is posted too, as a dry run.
	 * @param name The reader's name for an id: call it for each character or thing the reason names, so each mind reads
	 * its own name for it (`\`${name(mira)}'s pack is full\``).
	 * @returns The reason, in words the agent can act on, or nothing. Default: every move may happen.
	 */
	validateTransfer?(move:Transfer<TEntity>, name:NameOf, deal:Deal<TEntity>):string | undefined;
	/**
	 * Whether `character` may make an offer to `other`, and that offer still stands. Default: with `withTalk` or
	 * `withHearing`, `other` makes out its words (`withTalk`'s range, then hearing's measure); else `other` is in its
	 * sight (`withSight`), else light passes between them (`getClarity`). Return undefined to leave it to the default.
	 */
	canOffer?(character:TEntity, other:TEntity):boolean | undefined;
	/**
	 * Whether `character` may go and pick up `item` from `from`, or steal it: the item where it lies, what holds it, or
	 * the one it steals from. Default: `item` is in its sight there (`withSight`; with what it knows others carry and
	 * containers hold, `canSeeInventoryOf`), else light passes between it and `from` (`getClarity`).
	 * Return true to let characters fetch what they cannot see (what is in a shut chest), and undefined to leave it to
	 * the default.
	 */
	canPickUp?(character:TEntity, item:string, from:TEntity):boolean | undefined;
	/**
	 * Whether `viewer` knows what `holder` carries: a character, or a container (a thing `isOpen` answers for). Asked for each one sight makes out that holds anything (shown `Bram (carrying: Purse, Bread)`, a
	 * container's as the items in it), for what `examine` looks at, and by the game for whom its failures may name
	 * ("needs KeyB, carried by William"): the library itself never measures the range. What it knows is what it may
	 * steal and take. Default: of a character, `viewer`'s kit has `steal` and `distance` is within its
	 * `getReach(viewer, 'steal')`; of a container, it is open and in sight. Undefined leaves it to the default (as a party
	 * that always knows what its own carry does for everyone else).
	 * @param distance Edge to edge ({@link Pose.size}); undefined where either has no place.
	 */
	canSeeInventoryOf?(viewer:TEntity, holder:TEntity, distance:number | undefined):boolean | undefined;
	/**
	 * Who owns `thing`, by id: of a thing nobody carries (a house, a plot, a cart), which changes hands by its owner
	 * changing. A `give` or `offer` of a thing this answers for and the giver does not carry (`getInventory`) goes
	 * straight to the deal, with no walk and no hand-over: only its owner may give it, `validateTransfer` still decides
	 * (`only at the town hall`), and `transfer` makes the receiver its owner. Sight shows it to its owner as
	 * `ThingA (yours)` and to everyone else as `Cart (Bram's)`, and watches read it as `owner(Cart)` and `Bram owns Cart`.
	 * An id, as the library names the owner and tells it from the characters.
	 * @returns `undefined` when no one owns it. Default: no one owns anything.
	 */
	getOwner?(thing:string):string | undefined;
	/**
	 * What holds the character `id` (a seat, a bed, a cart, a cage), by id. Unlocks `enter` and `leave`. Getting in and
	 * out are moves whose thing is the character: `enter` from where it is (the character itself, else what held it) to
	 * the holder, `leave` from the holder to nothing, the ground where it is. So `validateTransfer` refuses them as any
	 * move ("Cage is locked"), and `transfer` makes them. Every walk starts with a `leave`: a character its holder will
	 * not let go stays where it is. One that rides what holds it (`WorldRoutes.getRide`) stays in.
	 * @returns `undefined` when nothing holds it. Default: nothing holds anyone.
	 */
	getHolder?(id:string):string | undefined;
	/**
	 * Make `move`, which `validateTransfer` allowed; for an owned thing nobody carries ({@link getOwner}), that is making
	 * `move.to` its owner. Throw only on a real error: the rules are already checked.
	 * @returns How to take it back. The library calls it only when a later move in the same deal fails, so the
	 * deal moves whole or not at all.
	 */
	transfer(move:Transfer<TEntity>):()=>void;
}

/**
 * The game's world, as the stock verbs need it. `TEntity` is whatever the game uses for things in its world
 * (a GameObject, an entity id, a record); ArcDirector never looks inside one. `find` is the only place an id
 * becomes an entity, and every other part receives entities. Vectors hold as many numbers as the game has
 * dimensions; the library reads that count from them.
 *
 * Each part unlocks verbs; a kit that grants a verb whose part is missing fails as the runners are wired. Queries
 * (`find`, `get…`) only read the world and may be called any time, often. Commands (the rest) change
 * the world; they announce what happened with `pushEvent`, as the game does when the player acts.
 *
 * | Part | Unlocks |
 * |--|--|
 * | `geometry` | watch geometry: `distance`, `nearby`, `isFacing`, `isLeft` / `isRight`, `manhattan`, …; bearings; hearing |
 * | `geometry.castRay`, `geometry.getClarity` | what sight sees and what sounds are muffled; the watch function `hasSightline` |
 * | `routes` (with `geometry`) | `go_to`, `follow`, `wander`, crowd formations, `pathDistance` / `isReachable`, `goTo` |
 * | `transfers` (with `geometry`) | `pick_up`, `drop`, `give`, `offer`, `steal` |
 * | `transfers.getHolder` (with `geometry`) | `enter`, `leave` |
 * | `useItem` | `use` |
 * | `getDescription` | `examine` |
 * | `getHealth` | `hp`, `isHurt`, `isHPFalling` and the like in watches |
 * | `getInventory` | the `carrying` sense; `isCarrying`, `inventory` in watches |
 *
 * Watches see the world through the queries: `me`, `others` and `items` are the things `getThings` lists, as
 * `getTags` and `getFields` describe them; a name no list holds is found with `find`. A world that gives none of
 * them still has watches, over the director's own characters.
 */
export interface HostWorld<TEntity, TPoint extends Vec = Vec, THit extends RayHit = RayHit> {
	// Queries

	/**
	 * The entity an id names: a character, a thing, a place, or an item (an item in a chest or a pack is found as
	 * its holder, since that is where it is).
	 * @returns `undefined` when there is no such thing, or it is gone. The library then fails the verb with
	 * "no such …" or "… is gone", so no other part needs to check.
	 */
	find(id:string):TEntity | undefined;
	/**
	 * What `character` learns by examining `target`. Unlocks `examine`.
	 * @param target An id, not an entity: it may name an item, and which one is meant depends on whose pack it is in.
	 * @param name The reader's name for an id: call it for each character or thing the text names, so each mind reads its
	 * own name for it (`\`${name(target)} is asleep\``).
	 * @returns What it learns; `undefined` when it cannot be examined from here.
	 */
	getDescription?(character:TEntity, name:NameOf, target:string):string | undefined;
	/**
	 * Whether the character `id` names has fallen: dead, knocked out or destroyed, but not gone (`find` still has it).
	 * Default: at no hp by `getHealth`, else never.
	 */
	hasFallen?(id:string):boolean;
	/**
	 * Whether `name` is an item in this world. Given, a reply whose trade names anything else is sent back to the model
	 * to write again, before it runs. Default: any name will do, and the deal's own rules are all that check it.
	 */
	isItem?(name:string):boolean;
	/**
	 * The ids of every character and thing watches list (`others` for those tagged `character`, `items` for the rest),
	 * in a stable order: asked once a tick. Leave out whoever no one should find there (one hidden from everyone). Default: the
	 * director's characters.
	 */
	getThings?():readonly string[];
	/**
	 * What `entity` is (`character`, `item`, `door`, `Undead`), for watches (`others.filter("Undead")`).
	 * @param viewer Whose watches ask, for a tag that depends on who looks (`enemy`); undefined for what it is to all.
	 */
	getTags?(entity:TEntity, viewer?:TEntity):readonly string[];
	/**
	 * The values watches read on `entity` (`me.gold`, `u.casting`).
	 * @param viewer Whose watches ask: answer only what that one may know (its own purse, not another's); undefined for
	 * what everyone may know.
	 */
	getFields?(entity:TEntity, viewer?:TEntity):{ readonly [name:string]:JsonValue | undefined } | undefined;
	/** What of `entity`'s values (`getFields`) may be set, and to what (`{ running: { type: 'switch' } }`); one it leaves out is read only. */
	getFieldSpecs?(entity:TEntity):{ readonly [name:string]:ValueSpec } | undefined;
	/** How hurt `entity` is; undefined for what has no health. */
	getHealth?(entity:TEntity):{ hp:number; maxHP:number } | undefined;
	/** Whether `entity` is open (a door, a chest, a bridge); undefined for what never opens. */
	isOpen?(entity:TEntity):boolean | undefined;
	/** Whether `entity` may `verb` now, the game's own cooldown over; undefined where it has none. */
	isReady?(entity:TEntity, verb:string):boolean | undefined;
	/** What `holder` wears and carries, or a container holds; undefined for what holds nothing. */
	getInventory?(holder:TEntity):Inventory | undefined;
	/**
	 * What of a carried `row` is news to its holder when it changes, and so may bring a memory to mind: by default
	 * `shown`, the words it reads the row by (`BridgePass x3`), so a count changing is news. `row.type` keeps a count
	 * that changes with every shot unnoticed, an arrow's; undefined, the row is never news.
	 */
	getItemNews?(row:ItemRow, shown:string):string | undefined;
	/**
	 * A word of the game's own that watches read and no thing goes by: a list (`landmarks`), a flag (`alarm`). Asked when
	 * a watch first reads it, before any feature's word and before `find`.
	 * @param viewer Whose watches ask; undefined for one with no body.
	 */
	getNamed?(name:string, viewer?:TEntity):ExprVal | undefined;

	// Commands

	/**
	 * Use a carried `item`, on `target` if given. Unlocks `use`. Both are ids as the model wrote them, so a target in
	 * someone's hands is still that thing, not its holder (`find` gives the holder): the world tells what is meant, as
	 * for `item`.
	 * @param target Already in reach of `character`.
	 */
	useItem?(character:TEntity, item:string, target?:string):Outcome;
	/**
	 * Give the item `itemID` in `holder` (a character, a chest, the item itself where it lies) the values `to`, in place of
	 * the ones it holds, taking one off its stack first where it is stacked: a copy split off so gets an id of its own.
	 * Unlocks item state (`ItemBehavior.state`). The game keeps `state` on its item through every move, split and save
	 * (`Transfer.state` for one a move makes), and stacks only copies `isSameState` says are alike.
	 * @returns The id of the changed item.
	 */
	setItemState?(holder:TEntity, itemID:string, to:ItemState):ItemOutcome;
	/**
	 * Set `entity`'s value `name` (one `getFieldSpecs` lists) to `value`, read as its spec takes it, as `by` did; or
	 * refuse with a reason. Its `undo` sets it back.
	 */
	setField?(entity:TEntity, name:string, value:JsonValue, by:string):Made;

	// Parts
	geometry?:WorldGeometry<TEntity, THit>;
	routes?:WorldRoutes<TEntity, TPoint>;
	transfers?:WorldTransfers<TEntity>;
}

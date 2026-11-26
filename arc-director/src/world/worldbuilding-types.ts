import type { StepArg } from '../arc/arc-types.js';
import type { VerbArgMap } from '../arc/stock-verbs.js';
import type { CharacterSpec } from '../director/director-types.js';
import type { JsonValue, Scalar } from '../json.js';
import type { Outcome, Transfer, Vec } from './world-types.js';

/** A side of a place or a thing: the compass, and above or below. A game adds its own (`left` in a side view, a hex's six). */
export const Side = { North: 'north', South: 'south', East: 'east', West: 'west', Above: 'above', Below: 'below' } as const;
export type Side = (typeof Side)[keyof typeof Side] | (string & {});

/**
 * The words that turn what is faced, in `spawn`'s `facing`: one at most, and last (`facing=[Well, bit_left]`). `left` and
 * `right` turn a quarter from the way faced, the `bit_` ones an eighth; `away` turns about (`facing=[Well, away]`, its back
 * to the Well). `inward` and `outward` face the middle of a formation, or away from it.
 */
export const Turn = { Left: 'left', Right: 'right', BitLeft: 'bit_left', BitRight: 'bit_right', Away: 'away', Inward: 'inward', Outward: 'outward' } as const;
export type Turn = (typeof Turn)[keyof typeof Turn];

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
 * Where something goes, never in numbers a model would see: `from` a thing, `toward` {@link Side}s and things (their
 * directions averaged), `distance` paces (`spawn(Bench, from=Well, toward=southwest, distance=3)`, the library turns a
 * `toward_amount` into one: half the way to a thing is half its distance from `from`); `by` a thing (beside it, on the
 * side `toward` says), `under` one; or `in` a place, `against` a side of it or a thing, `on` a thing (`in` may go with
 * `on`, `under` and `by`). The library finds the things named and refuses a name `find` has not; a `toward` word it
 * finds no thing for comes as written, a side the game knows or refuses. The host resolves it once, from `from` by its
 * routes (a raycast where none go), so nothing lands in a river or a wall, or says why it cannot.
 */
export interface Placement<TEntity> {
	from?:TEntity;
	toward?:readonly (Side | TEntity)[];
	distance?:number;
	/**
	 * Paces from where the rest land (or this one lands, with no one else to place it by), in the world's axes: one slot
	 * of a `count`'s {@link Formation}, worked out by the library. Add it to the spot resolved.
	 */
	offset?:Vec;
	/**
	 * Which way the one placed faces, asked at the point the host put it, so it can turn its body: the library works out the
	 * sides, things, turn and formation the model gave from there. None when it said nothing, or nothing can be told there
	 * (the thing it faces is where it stands).
	 */
	facing?:(point:Vec)=>Facing | undefined;
	/** A place's id ({@link PlaceRow}): it may be just ground, no entity. */
	in?:string;
	by?:TEntity;
	under?:TEntity;
	against?:Against<TEntity>;
	on?:TEntity;
}

/** A change the game made, and how to take it back; without `undo` it stays, whatever else the arc does. */
export interface Made extends Outcome {
	undo?:()=>void;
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

/** A room or open ground the gamemaster digs, `width` by `depth` cells. */
export interface RoomSpec<TEntity> {
	id:string;
	width:number;
	depth:number;
	/** In cells, when the model gave one; else the game's own. */
	height?:number;
	at:Placement<TEntity>;
}

/**
 * A value the game is balanced by, as it is now: a number in a range, one of its named options (`weather`: `clear`,
 * `storm`), `true` or `false` (a dial whose value is a boolean), or a type of the game's own, read with its `parse`.
 */
export interface Dial<T = Scalar> {
	get():T;
	set(value:T):Made;
	/** A model's `to` as a value, or none to refuse it. Needed for a type of the game's own; else numbers, options and true or false are read. */
	parse?(text:string):T | undefined;
	/** The value as a model reads it in the dial's row. Default: `String(value)`. */
	show?(value:T):string;
	/** What `to` may be, as a refusal says it (`a time like 18:30`). Default: the range, the options, or true or false. */
	takes?:string;
	min?:number;
	max?:number;
	/** What a number snaps to, from `min` (or 0): `1` for whole numbers. */
	step?:number;
	options?:readonly string[];
	help?:string;
}

/** How `spawn`'s `count` stand: in a row, round a ring, or in ranks. Each is laid out by the library and handed to the host as {@link Placement.offset}. */
export const Formation = { Line: 'line', Circle: 'circle', Block: 'block' } as const;
export type Formation = (typeof Formation)[keyof typeof Formation];

/** What of a new character `spawn` may vary, each an arg of the same name (`spawn(Villager, role=Baker, carrying={"Bread":3})`). A kind lists the ones it allows. */
export const PersonaPart = { Role: 'role', Traits: 'traits', Backstory: 'backstory', Feeling: 'feeling', Carrying: 'carrying' } as const;
export type PersonaPart = (typeof PersonaPart)[keyof typeof PersonaPart];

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
}

/** A kind of character `spawn` puts down (`Villager`, `Wolf`): the host makes its body, the library adds the character from the rest. */
export interface CharacterKind<TCtx = unknown> extends CharacterSpec<TCtx>, SpawnKind {
	type:'character';
	/**
	 * What `spawn` may change of each one it adds, over this spec: `role` and `traits` (its identity), a `backstory` (a pinned
	 * memory), a `feeling` (`withFeelings`), what it is `carrying` (made from nothing, `withWorld` transfers). Any other is refused.
	 */
	varies?:readonly PersonaPart[];
}

/** One change a gamemaster made, as it was applied: its verb, its args with the IDs it made, and its seed. */
export interface BuildStep {
	verb:string;
	args:Record<string, JsonValue>;
	seed:number;
}

/**
 * What a game lets a gamemaster build in its world (`withWorldbuilding`): places to name, kinds to put down, and dials to
 * tune. All of it optional: a verb is there for each callback the game gives (`spawn` needs `spawn` and `getKinds`,
 * `tune` needs `getDials`). Things are named, never numbered: where a thing goes is a {@link Placement}. Every change is
 * journaled and replayed on load, but for what `isSavedByGame` says the game saves itself.
 */
export interface Worldbuilding<TEntity, TCtx = unknown> {
	/** The values the game is balanced by, by name: what `tune` sets. */
	getDials?():Readonly<Record<string, Dial<unknown>>>;
	/** The places the gamemaster may name and build in: what `in=` names. Read only. */
	getPlaces?():readonly PlaceRow[];
	/** What `spawn` may put down, by name: a thing, or a character, whose spec is the library half of it. */
	getKinds?():Readonly<Record<string, CharacterKind<TCtx> | ThingKind>>;
	/**
	 * A `kind` called `id` at `at`: a thing, or a character's body. `seed`: for anything the game randomizes, so a replay
	 * makes the same. `params`: the kind's own, as checked ({@link SpawnKind.params}); only the ones written.
	 */
	spawn?(kind:string, id:string, at:Placement<TEntity>, seed:number, params:Readonly<Record<string, StepArg>>):Made;
	/** `thing` is a name, as in a {@link Transfer}: one in a pack is no entity of its own (`find` gives its holder). */
	move?(thing:string, at:Placement<TEntity>):Made;
	/** A copy of `thing`, with its contents, called `as`. */
	copy?(thing:string, as:string, at:Placement<TEntity>, seed:number):Made;
	/** Take `thing` away: a thing, or a character's body (the library removes the character once its body is gone). */
	remove?(thing:string):Made;
	/** Dig a room or open ground. */
	dig?(room:RoomSpec<TEntity>, seed:number):Made;
	/** Once after a tick that changed anything, and after a load's replay: rebuild meshes, routes and light. */
	commit?():void;
	/** Whether the game's own save already holds what `step` made. Default false: a load replays every step. */
	isSavedByGame?(step:BuildStep):boolean;
}

import type { StepArg } from '../arc/arc-types.js';
import type { ArgSpec, VerbArgKind } from '../arc/stock-verbs.js';
import type { Pose } from '../world/world-types.js';
import type { Character } from './Character.js';

/**
 * What of the body an emote is done with. A character shows one emote on each part at once, so its arms cross while it
 * leans: a new one takes the place of the last on its own part only. `Body` is the whole body, which then does nothing
 * else and no longer walks. Any other part leaves the rest free. A game can add its own parts (e.g. `'face'`).
 */
export const EmotePart = { Body: 'body', Arms: 'arms', Head: 'head' } as const;
export type EmotePart = (typeof EmotePart)[keyof typeof EmotePart] | (string & {});

/** What an emote's target is to it. */
export enum EmoteKind {
	/** Done with no target (a jump, crossed arms): one a model writes is left out. */
	Alone = 'alone',
	/** Aimed at it from where the character stands (a bow, a point, a wave), or from near enough (`reach`). It fails out of its sight. */
	Toward = 'toward',
	/**
	 * Done at a place the character goes to first (leaning on a wall, warming hands at a fire): the one the host picks
	 * ({@link AtEmote.getSpot}), else where `go_to` of its target ends.
	 */
	At = 'at',
	/**
	 * Both do it at once (a handshake, a dance). The character goes to them, then waits for them to do the same emote with
	 * it, or the one that answers it, unless they join unasked ({@link EmotesOptions.canJoinUnasked}).
	 */
	With = 'with',
}

/** An emote's own args as the model wrote them, by name: only those it has, each within what it takes. */
export type EmoteArgs = { readonly [arg:string]:StepArg };

/** What every emote has. A game's definitions add their clips to it. */
export interface EmoteBase<TEntity = unknown> {
	/** Default `Arms`. */
	part?:EmotePart;
	/**
	 * What a model may choose about it, each an optional arg of `emote`: the words it takes (`{ duration: ['short', 'long'] }`),
	 * or a kind. One written for an emote that has no such arg is left out.
	 */
	args?:{ readonly [arg:string]:readonly string[] | VerbArgKind | ArgSpec };
	/**
	 * Shows it, in place of whatever its part shows, and answers how long it lasts in game seconds: `Infinity` until something
	 * ends it (the character walks off, another emote on its part, `emote(none)`), 0 when nothing was shown. Asked once the
	 * character is where it does it.
	 */
	play(call:EmoteCall<TEntity>, args:EmoteArgs):number;
}

/** What one doing an emote that takes no target is seen doing. */
export interface SeenAlone {
	/** With no target: `jumping`. */
	seen:string;
	seenTo?:undefined; // So that `emote.seenTo` reads on every kind of emote without narrowing it first.
}

/** What one doing an emote that always has a target is seen doing. */
export interface SeenTargeted {
	seen?:undefined; // So that `emote.seen` reads on every kind of emote without narrowing it first.
	/** To `{target}`: `hugging {target}`. */
	seenTo:string;
}

/** What one doing an emote with or without a target is seen doing. */
export interface SeenEither {
	/** With no target: `bowing`. */
	seen:string;
	/** To `{target}`: `bowing to {target}`. */
	seenTo:string;
}

/** An emote with no target. */
export interface AloneEmote<TEntity = unknown> extends EmoteBase<TEntity>, SeenAlone {
	kind?:EmoteKind.Alone;
}

/** An emote aimed at its target. */
export interface TowardEmote<TEntity = unknown> extends EmoteBase<TEntity> {
	kind:EmoteKind.Toward;
	/** How near its target it must be, in the game's units: farther, it walks up to them first (a pat on the head). Default: anywhere in sight. */
	reach?:number;
	/**
	 * What a character it is aimed at shows in turn, aimed back, unasked: the one there is, or the one its System One picks
	 * (at random with none). `none` is to show nothing.
	 */
	reactions?:readonly string[];
}

/** An emote done at a place. */
export interface AtEmote<TEntity = unknown> extends EmoteBase<TEntity> {
	kind:EmoteKind.At;
	/**
	 * Where it is done: the nearest spot by its target or, with no target, around. Without this, it is done where `go_to` of its
	 * target ends, or where the character stands with no target. When this answers nothing, there is no such spot: it fails.
	 */
	getSpot?(call:EmoteCall<TEntity>):Pose | undefined;
}

/** An emote two do together. */
export interface WithEmote<TEntity = unknown> extends EmoteBase<TEntity>, SeenTargeted {
	kind:EmoteKind.With;
	/** What one waiting for `{target}` to join is seen doing: `holding out a hand to {target}`. */
	invites:string;
	/** The `With` emote its partner does to join: lifting is answered by being lifted. Default: the same one. */
	answer?:string;
	/** How near the two must be, in the game's units. Default: as near as `go_to` comes. */
	reach?:number;
	/** Game seconds it waits for them to join. Default 8. */
	patience?:number;
	/** Shows it waiting. {@link EmoteBase.play} is called for both once they do it. */
	invite?(call:EmoteCall<TEntity>, args:EmoteArgs):void;
}

/** One emote, as everyone needs it but its animation. */
export type EmoteDef<TEntity = unknown> = AloneEmote<TEntity> | ((TowardEmote<TEntity> | AtEmote<TEntity>) & (SeenTargeted | SeenEither)) | WithEmote<TEntity>;

/** One emote a character is to show. `TEmote` is the game's own definition. */
export interface EmoteCall<TEntity = unknown, TEmote extends EmoteDef<TEntity> = EmoteDef<TEntity>> {
	action:string;
	emote:TEmote;
	character:Character<TEntity>;
	body:TEntity;
	/** The id of whom or what it is aimed at. */
	target?:string;
	/** One done `With` another: what their mind chose of theirs. */
	partnerArgs?:EmoteArgs;
	/** One done `At` a place: where it stands and which way it faces, as `getSpot` answered. */
	spot?:Pose;
	/** True when the game was saved and loaded again. */
	isResumed?:boolean;
}

/** What `withEmotes` takes. */
export interface EmotesOptions<TEntity = unknown, TEmote extends EmoteDef<TEntity> = EmoteDef<TEntity>> {
	/** Every emote there is, by the name `emote(action)` takes. A second `withEmotes` adds to the first's. */
	emotes:{ readonly [key:string]:TEmote };
	/** Nothing is shown on `part` of `character` any more: it ended, or a move is over. */
	stop(character:Character<TEntity>, part:EmotePart):void;
	/** Whether `partner` does a `With` emote as soon as it is asked, with no Arc of its own (a crowd extra). Default: it answers for itself, by doing it too. */
	canJoinUnasked?(partner:Character<TEntity>, call:EmoteCall<TEntity, TEmote>):boolean;
}

/** An emote a character shows now. */
export interface ShownEmote {
	action:string;
	target?:string;
	args?:EmoteArgs;
	partnerArgs?:EmoteArgs;
	/** Game time it ends by itself; none, it is held. */
	until?:number;
	/** It waits for its partner. */
	isWaiting?:boolean;
}

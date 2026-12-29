import type { Condition } from '../director/director-types.js';

/** A character's id is its name. `role` is an optional plain tag others may also address it by (`Herbalist`). */
export interface Identity {
	role?:string;
	/** Shown to its mind beside the role; change them with `Persona.setIdentity`. */
	traits?:string[];
}

/**
 * Something a character or collective wants. Once reached it stops being a goal: it stays pinned as a memory for
 * {@link GOAL_PINNED_THOUGHTS} thoughts, and after that only `recall` finds it.
 */
export interface Goal<TEntity = unknown> {
	text:string;
	priority?:number;
	/**
	 * When it is reached: a watch, as its voice sees the world (`'isCarrying("Loaf")'`), or a test of that voice's
	 * body. Asked as often as watches are. Omit to leave it to the mind, which reads its goals every thought and
	 * ends one with `finish_goal`.
	 */
	until?:Condition<TEntity>;
}

/** A goal of any game's, as a persona keeps it: its `until` is the director's to ask (`ArcDirector.isMet`). */
export interface PersonaGoal extends Omit<Goal, 'until'> { until?:string | ((...args:never[])=>boolean) }

/** Thoughts a reached goal stays pinned, as long as the thoughts that keep a mentioned article or a tool's result from repeating. */
export const GOAL_PINNED_THOUGHTS = 5;

/** Standing conditions: short name → watch-language expr. */
export type Watches = { [name:string]:string };

/** The verb that sets a dial (`withDials`): a kit that lists a dial has it, last among its verbs. */
export const TUNE_VERB = 'tune';

/** The verb that puts a kind down (`withWorldbuilding`): a kit that lists kinds may spawn only those. */
export const SPAWN_VERB = 'spawn';

/**
 * What a character or collective may use, fetched every tick from its `kit`: the verbs it runs, the senses and tools its
 * mind gets, the dials it reads and sets, and how long each verb rests after use. Its lists only pick from what the
 * director registered; they add nothing. A fixed kit with no verb and no dial is a mistake the director refuses.
 */
export interface Kit {
	/** The verbs it may run; `tune` comes with {@link dials}. */
	verbs:readonly string[];
	/** The senses its mind gets; omitted, all; `[]`, none. */
	senses?:readonly string[];
	/** The tools its mind may call; omitted, all but those a kit must name (`ToolSpec.isOptIn`, `screenshot`); `[]`, none. */
	tools?:readonly string[];
	/** The dials whose rows it reads and that it sets with `tune` (`withDials`); omitted, none, as a dial changes the game. */
	dials?:readonly string[];
	/** The kinds it may `spawn`; omitted, every kind the game has. */
	kinds?:readonly string[];
	/** Game seconds after a verb before it may run it again, by verb, over the verb's own (`VerbDef.cooldown`). */
	cooldowns?:{ readonly [verb:string]:number };
	/** Game seconds a step takes once in reach, before its effect, by verb, over the verb's own (`VerbDef.duration`): a slower troll. */
	durations?:{ readonly [verb:string]:number };
}

/** Plain object (mutate in place, or use getters) or a callback. */
export type KitSource<TEntity = unknown> = Kit | ((body:TEntity)=>Kit);

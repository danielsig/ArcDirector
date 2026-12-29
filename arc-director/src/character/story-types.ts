import type { CharacterSpec } from '../director/director-types.js';
import type { JsonValue } from '../json.js';
import type { MemoryDraft } from '../memory/store.js';
import type { Goal, Kit } from './character-types.js';
import type { QuestRecord } from './QuestsFeature.js';

/**
 * A story, as its file holds it (`the-long-road.story.json`): threads, each compiled to one quest its gamemaster
 * follows, and the characters and named conditions they read. Plain data: `JSON.parse` reads it, and a game may also
 * build one in code.
 */
export interface Story {
	/** Its name: what `startStory` and `getStanding` are asked by. */
	story:string;
	/** Whom its threads are for unless a thread says, by id: `"Player"`, or its gamemaster's id for a thread of its own. */
	for?:string | readonly string[];
	/** The gamemaster that follows it, by id. Default: the director's only one. */
	gamemaster?:string;
	/**
	 * What a judge is asked before a gamemaster's `start_story` starts it (`"Start once the players have shown they want
	 * to leave town"`). Without it no gamemaster may start it.
	 */
	judge?:string;
	/** Named yes-or-no conditions its gates read (`"hasTank": "count(others, u => u is 'party' && u is 'tank') > 0"`), asked as its gamemaster sees the world. */
	conditions?:{ readonly [name:string]:string };
	/** Characters it adds, by id, each the library's own spec, written as data. */
	characters?:{ readonly [id:string]:StoryCharacter };
	threads?:readonly StoryThread[];
	/** The writer's comment: kept, never read. */
	note?:string;
	/** The game's own: kept, never read. */
	data?:JsonValue;
}

/**
 * A character of a story's file: {@link CharacterSpec} as data (no `create`, a `kit` that is no callback, goals reached by a
 * watch), so it fits a spec of any game's, with the writer's `note` and the game's own `data`.
 */
export interface StoryCharacter extends Omit<CharacterSpec, 'create' | 'kit' | 'goals'> {
	kit?:Kit;
	/** Its goals, each `until` a watch. */
	goals?:StoryGoal[];
	note?:string;
	data?:JsonValue;
}

/** A goal of a story's character: reached as its `until`, a watch, holds. */
export interface StoryGoal extends Omit<Goal, 'until'> {
	until?:string;
}

/** What a thread lets whoever holds it use while it is under way, on top of their own kit. */
export type StoryKit = Partial<Pick<Kit, 'verbs' | 'kinds' | 'dials'>>;

/**
 * One thread of a story: one quest. It begins at the first of its `starts` that passes (at once with none), shows its
 * `steps` as progress, and ends at the first of its `endings` that passes.
 */
export interface StoryThread {
	/** One word, its own among every quest of the director and no character's id. */
	name:string;
	/** What its holder is to bring about, written to whom `for` names. */
	objective:string;
	/** What the player is shown of it, if anything. */
	narrative?:string;
	/** Whom it is for, by id; the story's `for` where left out. */
	for?:string | readonly string[];
	giver?:string;
	/** The board it is up on, for whoever takes it, in place of `for`. */
	on?:string;
	/** Up on a board: a copy for each who takes it. */
	each?:boolean;
	/** The thread it is part of: it begins only while that one is under way, and lapses if that one ends first. */
	within?:string;
	/** Kept in the file and out of play. */
	isDraft?:boolean;
	/** It begins again after each ending, as often and as far apart as this says. */
	repeats?:StoryRepeat;
	starts?:readonly StoryGate[];
	steps?:readonly StoryStep[];
	/** None: it ends as it begins, at `done`. */
	endings?:readonly StoryGate[];
	/** What its holder may use while it is under way, granted as it begins and gone as it ends. */
	kit?:StoryKit;
	/** Memories pinned while it is under way, and forgotten as it ends. */
	memories?:readonly MemoryDraft[];
	note?:string;
	data?:JsonValue;
}

/**
 * How often a thread happens. Each field is a number or a watch that gives one (`"240 * patience()"`); a duration reads
 * as its seconds (`"4min"`).
 */
export interface StoryRepeat {
	/** The most times it happens. Default: no limit. */
	limit?:number | string;
	/** The most tries it gets: each draw of its starts' chance or judge, passed or not, and each time it begins. Default: no limit. */
	attempts?:number | string;
	/** Game seconds it rests before each try: as it first waits, after each run, and after a try that did not pass. */
	interval?:number | string;
	/** 1: every rest is the interval. 0: anywhere from nothing to twice it. Between, evenly between those. Default 1. */
	regularity?:number | string;
	/** A watch: its tries count from none again once, as it comes to hold. */
	resetWhen?:string;
}

/**
 * A start or an ending of a thread. It passes once every thread `after` names has ended (at an ending named for it,
 * `"Thread.ending"`), those `order` names ended in that order, and `when` holds; then, where it has a `chance`, by the
 * dice, and where it has a `judge`, by the judge's word.
 */
export interface StoryGate {
	name:string;
	/** `"Thread"`: it ended, however. `"Thread.ending"`: it ended so; two endings of one thread are either. */
	after?:readonly string[];
	/** As `after`, each having ended no earlier than the one before it. */
	order?:readonly string[];
	when?:string;
	/** From 0 to 1, or a watch that gives one, read as it comes up. Gates of one list that come up together share one roll. */
	chance?:number | string;
	/** What a judge is asked, as it comes up, before it passes: a no counts as a try. */
	judge?:string;
	/** What runs as it passes, by its story's gamemaster, whatever its kit: Arc JSON steps, `me` whom the thread is for. */
	do?:readonly JsonValue[];
	/** Memories kept from as it passes, after its `do`. */
	remember?:readonly MemoryDraft[];
	note?:string;
	data?:JsonValue;
}

/** A step of a thread: done once `until` holds or every thread `after` names has ended; or a group of them. */
export type StoryStep =
	| { text:string; until?:string; after?:readonly string[]; data?:JsonValue }
	/** Its steps in any order. */
	| { all:readonly StoryStep[] }
	/** Done when one of its steps or paths is. */
	| { any:readonly StoryStep[] }
	/** Inside `any`: one way, its steps in order. */
	| { path:string; steps:readonly StoryStep[] };

/** Something wrong with a story, where it is: the thread, and the field by its path in the file (`endings.wagon.after`). */
export interface StoryProblem {
	thread?:string;
	part:string;
	message:string;
	/** Worth a look, but no fault: `addStory` takes the story all the same. */
	isAdvice?:boolean;
}

/**
 * What a thread's file says of how its gates pass and how often it happens, kept on its quest's record as it last took
 * them from the file (`QuestRecord.rules`), so a file patched under a thread under way changes none of it.
 */
export interface ThreadRules {
	repeats?:StoryRepeat;
	/** Each start and ending, by name: its dice, its judge and what it gives to remember. */
	gates:{ [gate:string]:Pick<StoryGate, 'chance' | 'judge' | 'remember'> };
}

/** Where a thread stands. */
export enum ThreadState {
	Waiting = 'waiting',
	UnderWay = 'underWay',
	Ended = 'ended',
	/** It waits on endings that can no longer happen, or its tries are spent. */
	Missed = 'missed',
}

/** Where a thread stands, how it ended, and how often it reached each ending. */
export interface ThreadStanding {
	state:ThreadState;
	/** The ending it reached last. */
	ending?:string;
	/** How often it reached each ending, over every run and copy. */
	endings?:{ readonly [ending:string]:number };
	/** Its record, as a quest. */
	quest?:QuestRecord;
}

/** How `addStory` adds a story's characters: by default, `director.addCharacter`. */
export interface StoryOptions {
	addCharacter?:(id:string, spec:StoryCharacter)=>void;
}

/** How `startStory` starts one. */
export interface StoryStart {
	/** The dice it rolls with. Default: made from its name, so every playthrough rolls the same. */
	seed?:number;
	/** Threads to count as ended, by name, at these endings: ruled as it starts, in wire order, running what they do. */
	ended?:{ readonly [thread:string]:string };
}

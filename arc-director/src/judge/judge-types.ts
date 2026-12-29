import type { Arc } from '../arc/arc-types.js';
import type { ArcRunner } from '../character/arc-runner.js';
import type { NamingText } from '../character/text-with-ids.js';
import type { ModelChat } from '../director/ModelSlots.js';
import type { JsonValue } from '../json.js';
import type { MemoryRecord } from '../memory/store.js';
import type { Mind } from '../mind/mind.js';
import type { ArcFormat, ToolSpec } from '../mind/mind-types.js';
import type { ShownAnswer } from '../mind/ShownAnswer.js';

/** What a judge is asked about: whose work, what it was asked, the parts it wrote, and the criteria it is held to. */
export interface JudgeAsk<TEntity = unknown> {
	runner:ArcRunner<TEntity>;
	/** What the runner was asked, as its mind heard it. */
	request?:NamingText;
	/** The parts of a held reply, in ids, as a Guard reads them: `part1.arc`, `part2.arc`, … */
	parts?:readonly Arc[];
	/** The criteria a Verifier holds the runner to. */
	criteria?:NamingText;
	/** The Verifier's round, from 1, and how many it has. */
	round?:number;
	rounds?:number;
}

/** A judge's tools to call before it is asked, each by name, chained: `tools.observe({ expr: 'others' }).see_map()`. */
export interface JudgeToolCalls {
	readonly [tool:string]:(args?:{ readonly [arg:string]:JsonValue })=>JudgeToolCalls;
}

/** What `always` is handed: the case, and its judge's tools to call for it. */
export interface JudgeAlways<TEntity = unknown> extends JudgeAsk<TEntity> {
	tools:JudgeToolCalls;
}

/** A tool of a judge's own: a {@link ToolSpec} whose handler is also handed the case it judges. */
export interface JudgeToolSpec<TEntity = unknown> extends Omit<ToolSpec<TEntity>, 'handler'> {
	handler:(body:TEntity, args:unknown, mind:Mind<TEntity>, chat:ModelChat, ask:JudgeAsk<TEntity>)=>JsonValue | ShownAnswer | Promise<JsonValue | ShownAnswer>;
}

/** What every judge takes. Each line of its prompt can be set; what is left out keeps its kind's default. */
export interface JudgeOptions<TEntity = unknown> {
	/**
	 * Its id: the one judge of its kind with this id, made or reconfigured. Default: its kind's name, numbered from the
	 * second on (`Guard`, `Guard2`), always a new judge.
	 */
	id?:string;
	/** Whose work it judges. Default: the gamemasters'. A runner with no mind is never judged. */
	for?:(runner:ArcRunner<TEntity>)=>boolean;
	/** Its first line: what it is for. */
	purpose?:string;
	/** The rules it holds the work to, a line each under `Rules:`. */
	constraints?:readonly string[];
	/**
	 * The judged runner's memories its case shows, under `Remembered:`: the `k` (default 3; 0 for none) that best match
	 * what the runner was asked and the criteria it is held to, of those `which` keeps (default: every one).
	 */
	memories?:{ k?:number; which?:(record:MemoryRecord)=>boolean };
	/** Lines more, after the rules. */
	instructions?:readonly string[];
	/** The model role it asks. Default: the judged runner's. */
	model?:string;
	/** The director's tools it may call, by name (`withTools`). None unless given: its case already shows what the judged runner senses. */
	tools?:readonly string[];
	/** Tools of its own, by name: their handlers are also handed the case (`getSimulation()?.judgeTool()`). */
	ownTools?:{ readonly [name:string]:JudgeToolSpec<TEntity> };
	/** Turns of tool calls it may take on one case. Default 3. */
	toolRounds?:number;
	/** Calls made for every case before it is asked, their answers under `Looked up for you`: `({ tools }) => tools.observe({ expr: 'others' })`. */
	always?:(ask:JudgeAlways<TEntity>)=>void;
	/**
	 * How it writes its verdict: as free Arc text with {@link ArcFormat.Unconstrained}, else as Arc JSON held to the
	 * verdict schema. Default {@link ArcFormat.ArcJSON}.
	 */
	arcFormat?:ArcFormat;
	/**
	 * Most tokens it reasons on one case before it answers; 0 for none. Default 256: a judge that reasons keeps to its
	 * one job, where one that does not judges more than it was asked. Cut off there, it answers from what it reasoned.
	 */
	reasoningBudget?:number;
	/** Tokens it reasons on one case before it is told to wrap up. It may then reason on up to its budget. Default 200. */
	reasoningWrapUpAt?:number;
	/** The line it is told to wrap up its reasoning. Default: to finish its thought in a few words and give its verdict. */
	reasoningWrapUpLine?:string;
}

/** How a Verifier ruled on its criteria: met, or let go once its rounds ran out with what was still `missing`. */
export interface CriteriaVerdict {
	criteria:NamingText;
	met:boolean;
	/** The round it was ruled in, from 1. */
	round:number;
	missing?:NamingText;
}

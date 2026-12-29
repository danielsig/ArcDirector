import { Channel } from '../arc/Channel.js';
import { VerbRegistry, type VerbDef } from '../arc/stock-verbs.js';

/**
 * Every verdict a judge may write, a verb each, run by no runner: a judge's reply is read with them and never enacted.
 * Each kind of judge is offered its own few, named for what it judges (a plan before it runs, a build once it has), so
 * none takes a name a game's own verb would want.
 */
const JUDGE_VERB_DEFS = {
	approve_plan: { args: {}, help: 'every part may run', channels: Channel.None },
	reject_plan: { args: { part: 'number', why: 'text' }, help: 'that part may not run, and why in a few words', channels: Channel.None },
	approve_build: { args: {}, help: 'all is well', channels: Channel.None },
	fix_build: { args: { what: 'text', where: 'text?' }, help: 'what is wrong and what to do about it, and where', channels: Channel.None },
	revert_build: { args: { commit: 'number', why: 'text' }, help: 'takes back that commit and every one after it', channels: Channel.None },
	set_criteria: { args: { text: 'text' }, help: 'what the world must be like once the request is done', channels: Channel.None },
} as const satisfies { readonly [verb:string]:VerbDef };

export type JudgeVerb = keyof typeof JUDGE_VERB_DEFS;

/** The verbs a Guard is on unless set: those that hand out what a game is balanced by, or change the world at once. */
export const GUARDED_VERBS:readonly string[] = ['quest', 'give', 'item', 'hurt', 'spawn'];

/** The verbs whose steps make or add something new in the world, or take it away: what a writer that is no gamemaster writes with them is judged by the game's rules. */
export const INVENTED_VERBS:readonly string[] = ['add_control', 'remove_control', 'add_ui', 'remove_ui', 'item', 'recipe'];

/** A registry of the verdicts `verbs`, for a judge's reply to be read with. */
export function judgeVerbs(verbs:readonly JudgeVerb[]):VerbRegistry {
	return new VerbRegistry().addAll(JUDGE_VERB_DEFS, ...verbs);
}

import type { SlateState } from './hud-model';

/** How a judge's work reads: while at it, once done, and as a plain verb. */
interface JudgeWords {
	doing:string;
	done:string;
	verb:string;
}

/** Each judge kind's words; a kind the game adds reads as judging. */
const JUDGE_WORDS:{ readonly [kind:string]:JudgeWords } = {
	guard: { doing: 'Guarding', done: 'Guarded', verb: 'guard' },
	verifier: { doing: 'Verifying', done: 'Verified', verb: 'verify' },
	reviewer: { doing: 'Reviewing', done: 'Reviewed', verb: 'review' },
};

const JUDGING:JudgeWords = { doing: 'Judging', done: 'Judged', verb: 'judge' };

function wordsOf(kind:string):JudgeWords {
	return JUDGE_WORDS[kind] ?? JUDGING;
}

/** What a judge of `kind` is doing in a thought in `state`, short: `Verifying…`, `Verified`. */
export function judgeLabel(kind:string, state:SlateState):string {
	const words = wordsOf(kind);
	return state === 'writing' ? `${words.doing}…` : state === 'done' ? words.done : state === 'failed' ? `Could not ${words.verb}` : `Stopped ${words.doing.toLowerCase()}`;
}

/** A thought's title in the talk with the gamemaster, `seconds` long: `Verifying 2.1 s`, `Verified in 2.1 s`. */
export function judgeTitle(kind:string, state:SlateState, seconds:string):string {
	const words = wordsOf(kind);
	return state === 'writing' ? `${words.doing} ${seconds}` : state === 'done' ? `${words.done} in ${seconds}` : state === 'failed' ? `Could not ${words.verb}: ${seconds}` : `Stopped ${words.doing.toLowerCase()}`;
}

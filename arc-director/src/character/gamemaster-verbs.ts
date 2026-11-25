import { Channel } from '../arc/Channel.js';
import type { VerbDef } from '../arc/stock-verbs.js';

/** Verbs a runner with authority over others runs (a gamemaster above all): what it tells them, and its scripts. */
export const STOCK_GAMEMASTER_VERB_DEFS = {
	tell: { args: { who: 'expr', text: 'text' }, help: 'they learn it and decide for themselves what to do', channel: Channel.None },
	script: { args: { name: 'law', arc: { kind: 'arc', not: ['law', 'script'] } }, help: 'runs its steps over and over, beside all else, until unscript', channel: Channel.None },
	unscript: { args: { name: 'law' }, help: 'stops that script', channel: Channel.None },
} as const satisfies Record<string, VerbDef>;

export type StockGamemasterVerb = keyof typeof STOCK_GAMEMASTER_VERB_DEFS;

/**
 * The kit a gamemaster spec without one gets: instructing minds, its own laws and scripts, speaking (its narration),
 * and the mind's own verbs. The world-making verbs join it where the host gives their parts.
 */
export const GAMEMASTER_VERBS:readonly string[] = [
	'command', 'tell', 'say', 'set_identity', 'law', 'unlaw', 'script', 'unscript', 'when', 'loop', 'if', 'wait', 'pass',
	'remember', 'think', 'set_goal', 'drop_goal', 'finish_goal', 'watch', 'unwatch',
];

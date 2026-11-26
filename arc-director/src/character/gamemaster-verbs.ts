import { Channel } from '../arc/Channel.js';
import type { VerbDef } from '../arc/stock-verbs.js';

/** Verbs a runner with authority over others runs (a gamemaster above all): what it tells them, and its scripts. */
export const STOCK_GAMEMASTER_VERB_DEFS = {
	tell: { args: { who: 'expr', text: 'text' }, help: 'they learn it and decide for themselves what to do', channel: Channel.None },
	transfer: { args: { from: 'id', to: 'id', give: 'bundle' }, help: 'an offer taken at once, from anyone to anyone: transfer(from=Sheriff, to=Player, give={"gold":100})', channel: Channel.None, impact: 0.8 },
	script: { args: { name: 'law', arc: { kind: 'arc', not: ['law', 'script'] } }, help: 'runs its steps over and over, beside all else, until unscript', channel: Channel.None },
	unscript: { args: { name: 'law' }, help: 'stops that script', channel: Channel.None },
	// Written `def fetch(item) { … }` or `def threats = …`; `arc-parse.ts` reads that form.
	def: { args: { name: 'string', params: 'string[]?', arc: 'arc?', query: 'expr?' }, help: 'your own verb of steps, or a named query: def fetch(item) { go_to(item) && pick_up(item) }, def threats = others.filter(…); the same name replaces', channel: Channel.None, impact: 0 },
} as const satisfies Record<string, VerbDef>;

export type StockGamemasterVerb = keyof typeof STOCK_GAMEMASTER_VERB_DEFS;

/**
 * The kit a gamemaster spec without one gets: instructing minds, its own laws and scripts, speaking (its narration),
 * and the mind's own verbs. The world-making verbs join it where the host gives their parts.
 */
export const GAMEMASTER_VERBS:readonly string[] = [
	'command', 'tell', 'transfer', 'quest', 'drop_quest', 'say', 'set_identity', 'law', 'unlaw', 'script', 'unscript', 'def', 'when', 'loop', 'if', 'wait', 'pass',
	'remember', 'think', 'set_goal', 'drop_goal', 'finish_goal', 'watch', 'unwatch',
	'spawn', 'move', 'copy', 'remove', 'dig', 'door', 'tune',
];

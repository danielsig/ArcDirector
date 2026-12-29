import { Channel } from '../arc/Channel.js';
import type { VerbDef, VerbSpec } from '../arc/stock-verbs.js';

/** Verbs a runner with authority over others runs (a gamemaster above all): what it tells them, and its scripts. */
export const STOCK_GAMEMASTER_VERB_DEFS = {
	tell: { args: { who: 'expr', text: 'text' }, help: 'they learn it and decide for themselves what to do', channels: Channel.None },
	transfer: { args: { from: 'id', to: 'id', give: 'bundle' }, help: 'an offer taken at once, from anyone to anyone: transfer(from=PersonA, to=Player, give={"ItemA":3})', channels: Channel.None, impact: 0.8 },
	script: { args: { name: 'law', arc: { kind: 'arc', not: ['law', 'script'] } }, help: 'runs its steps over and over, beside all else, until unscript(name)', channels: Channel.None },
	unscript: { args: { name: 'law' }, help: 'stops that script', channels: Channel.None },
	// Written `def fetch(item) { … }` or `def threats = …`; `arc-parse.ts` reads that form.
	def: { args: { name: 'string', params: 'string[]?', arc: 'arc?', query: 'expr?' }, help: 'your own verb of steps, or a named query: def fetch(item) { go_to(item) && pick_up(item) }, def threats = others.filter(…); the same name replaces', channels: Channel.None, impact: 0 },
} as const satisfies { [verb:string]:VerbDef };

/**
 * The verbs it shares with a collective, as a gamemaster's: its laws reach only itself, so it orders others from inside
 * them too, though never inside an order; and its tags go on whomever it names.
 */
export const AS_GAMEMASTER:{ readonly [verb:string]:(spec:VerbSpec)=>VerbDef } = {
	command: (spec) => ({ ...spec, args: { ...spec.args, arc: { kind: 'arc', not: ['command'] } }, isRootOnly: false }),
	tag: (spec) => ({ ...spec, help: 'a label on whomever who picks, the Player too: units.filter("TagA") picks them, u is "TagA" reads it' }),
	untag: (spec) => ({ ...spec, help: 'takes that label off' }),
};

export type StockGamemasterVerb = keyof typeof STOCK_GAMEMASTER_VERB_DEFS;

/**
 * The kit a gamemaster spec without one gets: instructing minds, its own laws and scripts, speaking (its narration),
 * and the mind's own verbs. The world-making verbs join it where the host gives their parts, `item` with
 * `withItemBehaviors`' item kinds, `recipe` with `withRecipes`, `requirements` with `withRequirements`, `region` and `unregion` with `addRegions`, `relay` and `unrelay` with `addRelays`, `add_control`, `remove_control`, `operate`, `add_ui`, `remove_ui` and `arrange` with `withControls`, and `hurt` and `revive` where the game registers them (no
 * character's kit has them, as an item's effect runs whatever its holder's kit). So do `open` and `close`, for doors and gates. Its dials, and with them `tune`, are the kit's own.
 */
export const GAMEMASTER_VERBS:readonly string[] = [
	'command', 'tell', 'transfer', 'quest', 'drop_quest', 'end_quest', 'say', 'set_identity', 'tag', 'untag', 'law', 'unlaw', 'script', 'unscript', 'def', 'when', 'loop', 'if', 'wait', 'pass',
	'remember', 'think', 'set_goal', 'drop_goal', 'finish_goal', 'watch', 'unwatch',
	'spawn', 'move', 'copy', 'remove', 'dig', 'furnish', 'clear', 'zone', 'lay', 'item', 'recipe', 'requirements', 'region', 'unregion', 'relay', 'unrelay', 'add_control', 'remove_control', 'operate', 'add_ui', 'remove_ui', 'arrange', 'hurt', 'revive', 'open', 'close',
];

/**
 * The tools a gamemaster spec without a kit gets, where the director registers them: the dice (`withDice`), `find`
 * for what its sight leaves out (`withSight`'s `notice` and `limit`), and `recall` for its memory, its skills and the
 * verbs its characters run.
 */
export const GAMEMASTER_TOOLS:readonly string[] = ['roll', 'find', 'recall'];

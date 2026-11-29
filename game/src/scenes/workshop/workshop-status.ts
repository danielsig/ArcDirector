import { showNamingText, type ArcResult, type BuildStep } from 'arc-director';
import type { GameHost } from '../../director/adapter';
import { pushChat } from '../../director/player-talk';

/** Per game, the journal's steps and the gamemaster's result told already. */
const told = new WeakMap<GameHost, { steps:Set<BuildStep>; result:ArcResult | undefined }>();

/** A change as the player reads it: `made Campfire1`, `dug NorthField`, `moved Cottage`. */
function changeLine({ verb, args }:BuildStep):string | undefined {
	const ids = Array.isArray(args.ids) ? args.ids.map(String) : [];
	switch (verb) {
		case 'spawn':
			return ids.length > 0 ? `made ${ids.join(', ')}` : undefined;
		case 'copy':
			return `copied ${String(args.thing)} as ${ids.join(', ') || String(args.as)}`;
		case 'move':
			return `moved ${String(args.thing)}`;
		case 'remove':
			return `took away ${String(args.thing)}`;
		case 'dig':
			return `dug ${String(args.name)}`;
		case 'tune':
			return `set ${String(args.dial)} to ${String(args.to)}`;
		default:
			return undefined;
	}
}

/**
 * What the gamemaster really changed, and what was refused, in the chat as its acts, read from the journal and its
 * results as they happen: never from its own words. Told "I have placed the campfire and the four humans", the player
 * saw an empty meadow; a refused spawn had gone by unseen.
 */
export function tellBuilds(host:GameHost):void {
	const gamemaster = host.arc?.gamemasters()[0];
	const journal = host.arc?.getWorldbuilding()?.journal;
	if (!gamemaster || !journal) {
		return;
	}
	// Its mind's result keeps the reply's first failure: a refused spawn before `; say(…)` went untold.
	const result = gamemaster.mind?.lastResult ?? gamemaster.lastResult;
	const was = told.get(host) ?? { steps: new Set(journal), result };
	const made = journal.filter((step) => !was.steps.has(step)).map(changeLine).filter((line) => line !== undefined);
	// A chain that failed further on takes back what it made.
	const undone = [...was.steps].filter((step) => !journal.includes(step)).map(changeLine).filter((line) => line !== undefined);
	const refused = result && result !== was.result && result.status === 'failed' ? `could not ${result.verb ?? 'do it'}: ${showNamingText(result.reason ?? '', (id) => id)}` : undefined;
	made.forEach((line) => pushChat(host, gamemaster.id, line, undefined, 'did'));
	undone.forEach((line) => pushChat(host, gamemaster.id, `undid: ${line}`, undefined, 'undid'));
	if (refused) {
		pushChat(host, gamemaster.id, refused, undefined, 'refused');
	}
	told.set(host, { steps: new Set(journal), result });
}

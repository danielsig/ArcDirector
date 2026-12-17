import { showNamingText, type ArcResult, type BuildStep } from 'arc-director';
import { compact, toMap } from 'arc-director/utils';
import type { GameHost } from '../../director/adapter';
import type { SceneGoals } from '../../director/game-types';
import { spaced } from '../../spaced';
import { pushChat } from '../../director/player-talk';

/** Per game, the journal's steps, each with what it made, and the gamemaster's result told already. */
const told = new WeakMap<GameHost, { steps:Map<BuildStep, readonly string[]>; result:ArcResult | undefined }>();

/** What `step` made by name. */
function madeBy({ args }:BuildStep):readonly string[] {
	return Array.isArray(args.ids) ? args.ids.map(String) : [];
}

/** A change as the player reads it: `made Campfire1`, `dug NorthField`, `laid out Oakham`. */
function changeLine(step:BuildStep):string | undefined {
	const { verb, args } = step;
	const ids = madeBy(step);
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
		case 'zone':
			return `laid out ${String(args.name)}`;
		case 'lay':
			return `made a ${String(args.kind)} from ${String(args.a)} to ${String(args.b)}`;
		case 'tune':
			return `set ${String(args.dial)} to ${String(args.to)}`;
		case 'furnish':
			return `furnished ${[args.place ?? []].flat().map(String).join(', ')}`;
		case 'clear':
			return `cleared ${[args.place ?? []].flat().map(String).join(', ')}`;
		default:
			return undefined;
	}
}

/**
 * What the gamemaster really changed, and what was refused, in the chat as its acts, read from the journal and its
 * results as they happen: never from its own words, which may say something stands that was refused.
 */
export function tellBuilds(host:GameHost):void {
	const gamemaster = host.arc?.gamemasters()[0];
	const journal = host.arc?.getWorldbuilding()?.journal;
	if (!gamemaster || !journal) {
		return;
	}
	// Its mind's result keeps the reply's first failure: a refused spawn before `; say(…)` is told too.
	const result = gamemaster.mind?.lastResult ?? gamemaster.lastResult;
	const steps = toMap(journal, (step) => step, madeBy);
	const was = told.get(host) ?? { steps, result };
	const made = compact(journal.filter((step) => !was.steps.has(step)).map(changeLine));
	// Taken back by a chain that failed further on, or by the player: whole, or some of what it made.
	const undone = [...was.steps].flatMap(([step, ids]) => {
		const left = steps.get(step);
		const gone = ids.filter((id) => !left?.includes(id));
		const line = left && gone.length === 0 ? undefined : changeLine({ ...step, args: { ...step.args, ...ids.length > 0 ? { ids: gone } : {} } });
		return line === undefined ? [] : [line];
	});
	const refused = result && result !== was.result && result.status === 'failed' ? `could not ${result.verb ?? 'do it'}: ${showNamingText(result.reason ?? '', (id) => id)}` : undefined;
	made.forEach((line) => pushChat(host, gamemaster.id, line, undefined, 'did'));
	undone.forEach((line) => pushChat(host, gamemaster.id, `undid: ${line}`, undefined, 'undid'));
	if (refused) {
		pushChat(host, gamemaster.id, refused, undefined, 'refused');
	}
	told.set(host, { steps, result });
}

/** How long a quest that ended stays on the goal track, game seconds. */
const ENDED_FOR = 8;

/** The player's newest quest on the goal track: its steps, each reached as it is done, then the quest itself; and what to do now. */
export function questGoals(host:GameHost):SceneGoals | undefined {
	const me = host.playerCharacter?.id;
	const quest = host.arc?.getQuests()?.quests.filter((q) => !!me && q.holders.includes(me) && (!q.ended || host.arc!.time - q.ended.at < ENDED_FOR)).at(-1);
	if (!quest) {
		return undefined;
	}
	const steps = quest.arc.flatMap((step, i) => (step.verb === 'step' ? [{ name: String(step.args.text), progress: quest.done.includes(String(i)) ? 1 : 0 }] : []));
	const name = spaced(quest.name) + (quest.ended ? `: ${quest.ended.ending}` : '');
	const now = quest.ended ? name : steps.find((step) => step.progress === 0)?.name ?? quest.text;
	return { left: { color: 'gold', goals: [...steps, { name, progress: quest.ended ? 1 : 0 }], now } };
}

import { Channel } from '../arc/Channel.js';
import { arcSteps, isArc, isOrder, verbsInside, type Arc, type Step } from '../arc/arc-types.js';
import { channelOf, GROUP_VERB, PASS_VERB, STOCK_ARC_VERBS, TEST_VERB, type VerbRegistry } from '../arc/stock-verbs.js';
import { arcArg } from '../arc/wire.js';
import type { ArcRunner } from '../character/arc-runner.js';
import { Character } from '../character/Character.js';
import { TUNE_VERB } from '../character/character-types.js';
import { Gamemaster } from '../character/Gamemaster.js';
import type { NamingText } from '../character/text-with-ids.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { RunnerClass } from '../director/director-types.js';
import { internalsOf } from '../internals.js';
import { sortBy, uniq } from '../utils/collections.js';
import { Automaton } from './Automaton.js';

/** The most verbs a refusal lists that a block may use. */
const FITS_SHOWN = 12;

/** Verbs that only order a block's steps, or hand them on, never act: a block may hold them whoever writes it. */
const FLOW_VERBS:ReadonlySet<string> = new Set([...STOCK_ARC_VERBS, 'wait', PASS_VERB, TEST_VERB, GROUP_VERB, 'command']);

/**
 * Each step of `arc` its runner runs as its own, however deep: none of an order's, which whoever takes it runs, and
 * none that is a part of a block (a control a block adds), though the steps in a part's own blocks are.
 */
function eachOwnStep(arc:Arc, verbs:VerbRegistry, visit:(step:Step)=>void, isParts = false):void {
	for (const step of arc) {
		if (!isParts) {
			visit(step);
		}
		Object.entries(isOrder(step) ? {} : step.args).forEach(([key, value]) => isArc(value) && eachOwnStep(value, verbsInside(step, verbs, key), visit, !!verbs.get(step.verb)?.args[key]?.parts));
	}
}

/**
 * Why `arcs`, blocks `writer` wrote for something in the world to run as its own steps, granted (a control's, an item's
 * effects), could not run there; none where every step fits. `runner` runs them: the thing's own runner, else the class
 * of those that will (`Automaton` for a thing at work, `Character` for an item's holder); `name` is what the refusal
 * calls it. Refused:
 * - an order (`command`) for what no character can do: `no character can revive`;
 * - a step its runner runs itself (none of an order's) of a verb the game wrote for other runners, or one `writer`, no
 *   gamemaster, could not give: a verb no character has, or on a runner with a kit of its own (a character) one that kit
 *   has not; with the verbs it may use instead, the game's own first (`Forge cannot hurt: its block may use …`);
 * - a `tune` of a dial there is not, or for such a writer one no such kit lists (`there is no dial time: hour`); one
 *   `on=` a thing always fits.
 */
export function unfitStep<TEntity>(director:ArcDirector<TEntity>, arcs:readonly Arc[], runner:ArcRunner<TEntity> | RunnerClass<ArcRunner<TEntity>>, writer:ArcRunner<TEntity>, name:string):NamingText | undefined {
	const verbs = director.verbs;
	const { runners, worldVerbs } = internalsOf(director);
	const own = runner instanceof Automaton || !('id' in runner) ? undefined : runner as ArcRunner<TEntity>;
	const hasOwnKit = own instanceof Character || (own !== undefined && runners.rows.get(own.id)?.spec.kit !== undefined);
	const holders = writer instanceof Gamemaster ? undefined : hasOwnKit ? [own!] : director.characters();
	const isGiven = (verb:string):boolean => !holders || FLOW_VERBS.has(verb) || verb === TUNE_VERB || holders.some((holder) => holder.activeVerbs().has(verb));
	const can = (verb:string):boolean => (own ? verbs.canBeRunBy(verb, own) : verbs.isFor(verb, 'id' in runner ? Automaton : runner)) && isGiven(verb);
	const dials = holders ? uniq(holders.flatMap((holder) => holder.refreshKit().dials ?? [])).filter((dial) => director.dials.has(dial)) : Object.keys(director.dials.all);
	const characters = director.characters();
	let refused:NamingText | undefined;
	let unfit:string | undefined;
	arcs.forEach((arc) => eachOwnStep(arc, verbs, (step) => {
		const ordered = isOrder(step) ? arcArg(step.args.arc, verbs) : undefined;
		const none = ordered && arcSteps(ordered).find((one) => !FLOW_VERBS.has(one.verb) && !characters.some((c) => c.activeVerbs().has(one.verb)));
		const dial = step.verb === TUNE_VERB && !step.args.on ? String(step.args.dial ?? '') : undefined;
		refused ??= none ? `no character can ${none.verb}` : dial !== undefined && !dials.includes(dial) ? `there is no dial ${dial}${dials.length > 0 ? `: ${dials.join(', ')}` : ''}` : undefined;
		unfit ??= can(step.verb) ? undefined : step.verb;
	}));
	if (refused !== undefined || unfit === undefined) {
		return refused;
	}
	// A block's steps are granted, so what may stand there is what its runner can run: the game's verbs, talk's `say`, a character's world verbs.
	const isCharacter = own instanceof Character || runner === Character;
	const isRun = (verb:string):boolean => !!verbs.getHandler(verb) || verb === 'say' || (isCharacter && !!worldVerbs.getHandler(verb));
	const acts = verbs.list().filter((spec) => channelOf(spec) !== Channel.None && isRun(spec.name) && can(spec.name)).map((spec) => spec.name);
	const fits = sortBy(acts, (verb) => (verbs.getHandler(verb) ? 0 : 1)).slice(0, FITS_SHOWN);
	return (show) => `${show(name)} cannot ${unfit}${fits.length === 0 ? '' : `: its block may use ${fits.join(', ')}`}`;
}

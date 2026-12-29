import { eachStep, type Arc, type Step } from '../arc/arc-types.js';
import { Channel } from '../arc/Channel.js';
import { argKind, channelOf, type VerbRegistry } from '../arc/stock-verbs.js';
import type { Rejected } from '../arc/compile.js';
import type { ArcRunner } from '../character/arc-runner.js';
import { showNamingText, type NameOf, type NamingText } from '../character/text-with-ids.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { HeldReply } from '../director/Feature.js';
import { URGENT } from '../director/ModelSlots.js';
import { internalsOf } from '../internals.js';
import { NAMING_KINDS } from '../mind/ids.js';
import type { Mind } from '../mind/mind.js';
import { programFiles, RunState } from '../mind/prompt.js';
import { indented } from '../text.js';
import { compact, uniq, uniqBy } from '../utils/collections.js';
import { JudgeFeature } from './JudgeFeature.js';
import type { JudgeAsk, JudgeOptions } from './judge-types.js';
import { GUARDED_VERBS, INVENTED_VERBS, type JudgeVerb } from './judge-verbs.js';
import { ArcFormat } from '../mind/mind-types.js';

/**
 * How a guard answers. What a part does once it runs is not its to judge: the game turns down what cannot work, and a
 * Verifier checks the work, so a guard that weighs either turns good work down on a guess.
 */
const GUARD_HOW = 'reject_plan(part, why) only a part that breaks a rule, or does harm that cannot be taken back; else approve_plan(). Taking away or changing what was built is no such harm: it can be built again. A part may use what the steps before it make. Whether it works, does all that was asked, or makes true what it says it will, is not yours to judge: the game turns down what cannot work, and the work is checked once it has run.';

/**
 * How `InventionGuard`, the guard of what a writer that is no gamemaster makes or adds, answers: by the game's rules and what
 * the game says alone, holding no stance of its own, so every stance is a rule the game gives.
 */
export const GUARD_OF_INVENTIONS = 'reject_plan(part, why) only a part that makes, adds or undoes what a rule forbids its maker; else approve_plan(). Judge by the rules and by what the game says alone: what no rule forbids may be made. A fact is what a rule is applied to, never a limit of its own. Whether a part works is not yours to judge: the game turns down what cannot work. A part may use what the steps before it make. In why, give the rule.';

/** Most tokens `InventionGuard` reasons on a case unless the game says: weighing each rule against the parts takes room. */
export const INVENTION_REASONING = 2048;

/** The rule `InventionGuard` holds makers to unless the game gives its own (`constraints`). */
export const INVENTION_RULE = 'What one makes or adds can do only what its maker can do itself.';

/** What a part turned down because no verdict on it came says, before the part: it is not wrong, only unread. */
const UNCHECKED = 'could not be checked, so it did not run; it was not at fault: send it again as it was:';

/** What a part the game's own {@link InventionsOptions.allows} turns down says. */
const NOT_ALLOWED = 'the game does not allow it';

/** The guard of what a writer that is no gamemaster makes, adds or takes away ({@link GUARD_OF_INVENTIONS}): off with `addGuard({ id: INVENTION_GUARD, on: [] })`. */
export const INVENTION_GUARD = 'InventionGuard';

/** Whether a step of `arc`, however deep in its blocks, passes `test`. */
function holds(arc:Arc, verbs:VerbRegistry, test:(step:Step)=>boolean):boolean {
	let found = false;
	eachStep(arc, verbs, (step) => {
		found ||= test(step);
	});
	return found;
}

/** A guard's case as its `lore` reads it: what it is asked, every id its parts name (their blocks too) and who made or added them, and every verb they use. */
export interface GuardCase<TEntity = unknown> extends JudgeAsk<TEntity> {
	named:readonly string[];
	verbs:readonly string[];
}

export interface GuardOptions<TEntity = unknown> extends JudgeOptions<TEntity> {
	/** The verbs whose steps it reads before they start, in their blocks too. Default {@link GUARDED_VERBS}. */
	on?:readonly string[];
	/** The last line of its prompt: how it answers. Default: reject only what breaks a rule or does harm that cannot be taken back. */
	how?:string;
	/**
	 * What the game says of this case, a line each under `The game says:` after the parts: the facts its rules apply to,
	 * from the game's state (`Merlin is a wizard of level 34`). None: for a maker that is no gamemaster, its own powers.
	 * `name` is the reader's name for an id: call it for each character or thing a line names, so the guard reads the
	 * names the judged mind uses (`({ named }, name) => named.map((id) => \`${name(id)} is level ${levelOf(id)}\`)`).
	 */
	lore?:(guardCase:GuardCase<TEntity>, name:NameOf)=>readonly string[];
}

/** A part of a reply that makes or adds something ({@link INVENTED_VERBS}), and who wrote it. */
export interface Invention<TEntity = unknown> {
	writer:ArcRunner<TEntity>;
	part:Arc;
}

/** The game's own word on what a writer that is no gamemaster makes or adds, before {@link INVENTION_GUARD} judges it (`withInventions`). */
export interface InventionsOptions<TEntity = unknown> {
	/** Whether `invention` may stand: false turns it down, nothing of it run; true hands it to the guard. */
	allows(invention:Invention<TEntity>):Promise<boolean>;
}

/**
 * Guards (`addGuard`): each reads a reply before the steps of its `on` verbs start, inside blocks too, and turns down the
 * parts that may not run, each with why; keeping is the default, but where no verdict comes, asked twice, every part it
 * was asked is turned down, to be written again. It reads the parts as files not started, what the writer was asked,
 * and what the reviews before it found; never the criteria and fixes the writer works toward, which the Verifier judges
 * once the work has run, nor the writer's memory or reasoning. What the game says of the case is under `The game says:`:
 * who made or added each thing its parts name (`Feature.getMaker`), and its `lore`. Every director has one, `Guard`, on
 * {@link GUARDED_VERBS}, which asks nothing while no kit it judges has those verbs, and `InventionGuard`, on what a
 * writer that is no gamemaster makes, adds or takes away ({@link INVENTED_VERBS}), by the game's rules alone
 * ({@link GUARD_OF_INVENTIONS}, {@link INVENTION_RULE} until the game gives its own), after the game's own
 * {@link InventionsOptions.allows}.
 */
export class GuardFeature<TEntity = unknown> extends JudgeFeature<TEntity, GuardOptions<TEntity>> {
	/** After the reviews whose notes it reads (a simulation's), and the criteria a Verifier writes. */
	public override readonly order = 95;
	private _allows:InventionsOptions<TEntity>['allows'] | undefined;

	protected override get verdicts():readonly JudgeVerb[] {
		return ['approve_plan', 'reject_plan'];
	}

	protected override get kind():string {
		return 'guard';
	}

	protected override get purpose():string {
		return 'You check a plan before it runs. You only judge.';
	}

	/** A reply holds back the writer's work. */
	protected override get priority():number {
		return URGENT;
	}

	/** Has `allows` say first what writers that are no gamemaster may make or add, before {@link INVENTION_GUARD} judges the rest. */
	public configureInventions({ allows }:InventionsOptions<TEntity>):this {
		this._allows = allows;
		return this;
	}

	public override isReviewed(mind:Mind<TEntity>, step:Step):boolean {
		return this.judges.some(([, options]) => this.guards(options, mind.voice, step));
	}

	private guards(options:GuardOptions<TEntity>, runner:ArcRunner<TEntity>, step:Step):boolean {
		return (options.on ?? GUARDED_VERBS).includes(step.verb) && this.isJudged(options, runner);
	}

	/**
	 * The parts of `reply` its guards reject, each with its why in the writer's names; each guard reads what those before it
	 * let stand; `allows` turns down what it will before {@link INVENTION_GUARD} reads the rest.
	 */
	public override async review(reply:HeldReply<TEntity>):Promise<readonly Rejected[]> {
		const runner = reply.mind.voice;
		const rejected:Rejected[] = [];
		const standing = (test:(step:Step)=>boolean):Arc[] => reply.parts.filter((part) => !rejected.some((r) => r.steps === part) && holds(part, runner.verbs, test));
		for (const [id, options] of this.judges) {
			if (id === INVENTION_GUARD && this._allows) {
				rejected.push(...await this.notAllowed(runner, standing((step) => this.guards(options, runner, step)), this._allows));
			}
			const parts = standing((step) => this.guards(options, runner, step));
			if (parts.length > 0 && !reply.signal?.aborted) {
				rejected.push(...await this.rejectedBy(id, options, reply, parts));
			}
		}
		return uniqBy(rejected, (r) => r.steps);
	}

	/**
	 * The parts of `parts` judge `id` rejects, asked again once where its first answer is no verdict (`approve_plan` or `reject_plan`):
	 * with none still, every one of them, to be written again; and every one, with its why, where it rejects a part there
	 * is none of. None where the thought was cut off.
	 */
	private async rejectedBy(id:string, options:GuardOptions<TEntity>, reply:HeldReply<TEntity>, parts:readonly Arc[]):Promise<Rejected[]> {
		const runner = reply.mind.voice;
		const ask = async ():Promise<Arc | undefined> => {
			const verdict = await this.judge(id, options, {
				ask: { runner, request: reply.mind.getBrief(), parts },
				verbs: this.verdicts,
				how: [options.how ?? GUARD_HOW],
				lines: this.caseLines(reply, parts, options),
				question: 'Which parts may not run?',
				signal: reply.signal,
			});
			const [approves, rejects] = [this.said(verdict, 'approve_plan'), this.said(verdict, 'reject_plan')];
			// An approval beside a rejection of no part is no verdict either way.
			const isTorn = approves.length > 0 && rejects.some((step) => !parts[Number(step.args.part) - 1]);
			return approves.length + rejects.length > 0 && !isTorn ? verdict : undefined;
		};
		const verdict = await ask() ?? (reply.signal?.aborted ? undefined : await ask());
		if (reply.signal?.aborted) {
			return [];
		}
		if (!verdict) {
			// The one refusal that shows what was written: the text is not at fault, and a thought on a fresh thread sends it again unchanged.
			return parts.map((part) => ({ steps: part, reason: `${UNCHECKED}\n${indented(reply.mind.shownSteps(part, runner.verbs, reply.mind.arcFormat))}\n` }));
		}
		const rejects = this.said(verdict, 'reject_plan').map((step) => ({ part: parts[Number(step.args.part) - 1], why: String(step.args.why ?? '').trim() || 'rejected' }));
		const stray = rejects.find(({ part }) => !part);
		return stray ? parts.map((part) => ({ steps: part, reason: stray.why })) : rejects.map(({ part, why }) => ({ steps: part!, reason: why }));
	}

	/** The parts of `parts` the game's `allows` turns down. */
	private async notAllowed(writer:ArcRunner<TEntity>, parts:readonly Arc[], allows:InventionsOptions<TEntity>['allows']):Promise<Rejected[]> {
		const rejected:Rejected[] = [];
		for (const part of parts) {
			if (!await allows({ writer, part })) {
				rejected.push({ steps: part, reason: NOT_ALLOWED });
			}
		}
		return rejected;
	}

	/** The case: what was asked, the parts as files not started, what the game says of them, and what was tried first. */
	private caseLines(reply:HeldReply<TEntity>, parts:readonly Arc[], options:GuardOptions<TEntity>):string[] {
		const runner = reply.mind.voice;
		const files = programFiles(parts.map((part, i) => ({
			path: `part${i + 1}.arc`,
			who: '',
			lines: indented(reply.mind.shownSteps(part, runner.verbs, ArcFormat.ArcText)).split('\n'),
			marks: new Map(),
			state: RunState.NotStarted,
			seconds: 0,
			endings: [],
		})));
		const name = (id:string):string => reply.mind.nameOf(id);
		const shown = (text:NamingText):string => showNamingText(text, name);
		const said = this.saidOf({ runner, request: reply.mind.getBrief(), parts }, options, name);
		return [
			...this.requestLines({ runner, request: reply.mind.getBrief() }),
			files,
			...said.length > 0 ? ['The game says:', indented(said.join('\n'))] : [],
			...reply.notes.length > 0 ? ['Tried first:', indented(reply.notes.map(shown).join('\n'))] : [],
		];
	}

	/** What the game says of `ask`'s parts, as `name` names: who made or added each thing they name, then the judge's `lore`, else its maker's own powers ({@link makerLore}). */
	private saidOf(ask:JudgeAsk<TEntity>, options:GuardOptions<TEntity>, name:NameOf):string[] {
		const { features } = internalsOf(this.director);
		const world = this.director.world;
		const isNamed = (word:string):boolean => !!this.runnerOf(word) || world?.find(word) !== undefined;
		const words:string[] = [];
		const verbs:string[] = [];
		(ask.parts ?? []).forEach((part) => eachStep(part, ask.runner.verbs, (step, inner) => {
			verbs.push(step.verb);
			Object.entries(step.args).forEach(([key, value]) => typeof value === 'string' && NAMING_KINDS.includes(argKind(inner.get(step.verb), key)) && words.push(...value.match(/[A-Za-z_$][\w$]*/g) ?? []));
		}));
		const makers = uniq(words.filter(isNamed)).flatMap((id) => compact(features.map((feature) => feature.getMaker(id))));
		const named = uniq([...words.filter(isNamed), ...makers.map(({ maker }) => maker)]);
		const lore = options.lore?.({ ...ask, named, verbs: uniq(verbs) }, name) ?? this.makerLore(ask.runner, name);
		return [...makers.map(({ said }) => showNamingText(said, name)), ...lore];
	}

	/**
	 * What the game says by default of a maker that is no gamemaster, where a judge has no `lore` of its own: its own
	 * powers, its kit's verbs that act and the dials it tunes (`Maker: Merlin. Its own powers: hex, heal; dials it tunes: hour.`).
	 */
	private makerLore(runner:ArcRunner<TEntity>, name:NameOf):string[] {
		if (this.director.gamemaster(runner.id) === runner) {
			return [];
		}
		const acts = runner.activeVerbs().list().filter((spec) => channelOf(spec) !== Channel.None).map((spec) => spec.name);
		const dials = (runner.refreshKit().dials ?? []).filter((dial) => this.director.dials.has(dial));
		return [`Maker: ${name(runner.id)}. Its own powers: ${acts.join(', ') || 'none'}${dials.length > 0 ? `; dials it tunes: ${dials.join(', ')}` : ''}.`];
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/**
		 * {@link GuardFeature}: a guard reads each reply that writes a verb of `on` before those steps start, and turns down
		 * the parts that may not run. Every director has one, `Guard`: `addGuard({ id: 'Guard', constraints: ['every quest
		 * pays its taker a reward'] })` reconfigures it; without an id, another is added (`Guard2`).
		 */
		addGuard(options?:GuardOptions<TEntity>):this;
		getGuards():GuardFeature<TEntity> | undefined;
		/**
		 * {@link GuardFeature}: what a writer that is no gamemaster makes, adds or takes away stands only where `allows` says,
		 * then judged by {@link INVENTION_GUARD} as ever (`addGuard({ id: INVENTION_GUARD, on: [] })` turns that guard off).
		 */
		withInventions(options:InventionsOptions<TEntity>):this;
	}
}
export function addGuard<TEntity>(this:ArcDirector<TEntity>, options:GuardOptions<TEntity> = {}):ArcDirector<TEntity> {
	return this.configureFeature(GuardFeature<TEntity>, () => new GuardFeature<TEntity>(), (guards) => guards.add(options));
}

export function withInventions<TEntity>(this:ArcDirector<TEntity>, options:InventionsOptions<TEntity>):ArcDirector<TEntity> {
	return this.configureFeature(GuardFeature<TEntity>, () => new GuardFeature<TEntity>(), (guards) => guards.configureInventions(options));
}

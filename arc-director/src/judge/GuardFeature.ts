import { arcSteps, type Arc, type Step } from '../arc/arc-types.js';
import type { Rejected } from '../arc/compile.js';
import type { ArcRunner } from '../character/arc-runner.js';
import { showNamingText } from '../character/text-with-ids.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { HeldReply } from '../director/Feature.js';
import { URGENT } from '../director/ModelSlots.js';
import type { Mind } from '../mind/mind.js';
import { programFiles, RunState } from '../mind/prompt.js';
import { indented } from '../text.js';
import { uniqBy } from '../utils/collections.js';
import { JudgeFeature } from './JudgeFeature.js';
import type { JudgeOptions } from './judge-types.js';
import { GUARDED_VERBS, type JudgeVerb } from './judge-verbs.js';

/**
 * How a guard answers. What a part does once it runs is not its to judge: the game turns down what cannot work, and a
 * Verifier checks the work, so a guard that weighs either turns good work down on a guess.
 */
const GUARD_HOW = 'reject(part, why) only a part that breaks a rule, or does harm that cannot be taken back; else approve(). Taking away or changing what was built is no such harm: it can be built again. A part may use what the steps before it make. Whether it works, does all that was asked, or makes true what it says it will, is not yours to judge: the game turns down what cannot work, and the work is checked once it has run.';

export interface GuardOptions<TEntity = unknown> extends JudgeOptions<TEntity> {
	/** The verbs whose steps it reads before they start. Default {@link GUARDED_VERBS}. */
	on?:readonly string[];
}

/**
 * Guards (`addGuard`): each reads a reply before the steps of its `on` verbs start, and turns down the parts that may
 * not run, each with why; keeping is the default. It reads the parts as files not started, what the writer was asked,
 * and what the reviews before it found; never the criteria and fixes the writer works toward, which the Verifier judges
 * once the work has run, nor the writer's memory or reasoning. Every
 * director has one, `Guard`, on {@link GUARDED_VERBS}, which asks nothing while no kit it judges has those verbs.
 */
export class GuardFeature<TEntity = unknown> extends JudgeFeature<TEntity, GuardOptions<TEntity>> {
	/** After the reviews whose notes it reads (a simulation's), and the criteria a Verifier writes. */
	public override readonly order = 95;

	protected override get verdicts():readonly JudgeVerb[] {
		return ['approve', 'reject'];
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

	public override isReviewed(mind:Mind<TEntity>, step:Step):boolean {
		return this.judges.some(([, options]) => this.guards(options, mind.voice, step));
	}

	private guards(options:GuardOptions<TEntity>, runner:ArcRunner<TEntity>, step:Step):boolean {
		return (options.on ?? GUARDED_VERBS).includes(step.verb) && this.isJudged(options, runner);
	}

	/** The parts of `reply` its guards reject, each with its why in the writer's names; each guard reads what those before it let stand. */
	public override async review(reply:HeldReply<TEntity>):Promise<readonly Rejected[]> {
		const runner = reply.mind.voice;
		const rejected:Rejected[] = [];
		for (const [id, options] of this.judges) {
			const parts = reply.parts.filter((part) => !rejected.some((r) => r.steps === part) && arcSteps(part).some((step) => this.guards(options, runner, step)));
			if (parts.length === 0 || reply.signal?.aborted) {
				continue;
			}
			const verdict = await this.judge(id, options, {
				ask: { runner, request: reply.mind.getBrief(), parts },
				verbs: this.verdicts,
				how: [GUARD_HOW],
				lines: this.caseLines(reply, parts),
				question: 'Which parts may not run?',
				signal: reply.signal,
			});
			rejected.push(...this.said(verdict, 'reject').flatMap((step) => {
				const part = parts[Number(step.args.part) - 1];
				return part ? [{ steps: part, reason: String(step.args.why ?? '').trim() || 'rejected' }] : [];
			}));
		}
		return uniqBy(rejected, (r) => r.steps);
	}

	/** The case: what was asked, the parts as files not started, and what was tried first. */
	private caseLines(reply:HeldReply<TEntity>, parts:readonly Arc[]):string[] {
		const runner = reply.mind.voice;
		const files = programFiles(parts.map((part, i) => ({
			path: `part${i + 1}.arc`,
			who: '',
			lines: indented(reply.mind.shownSteps(part, runner.verbs, 'text')).split('\n'),
			marks: new Map(),
			state: RunState.NotStarted,
			seconds: 0,
			endings: [],
		})));
		return [
			...this.requestLines({ runner, request: reply.mind.getBrief() }),
			files,
			...reply.notes.length > 0 ? ['Tried first:', indented(reply.notes.map((note) => showNamingText(note, (id) => reply.mind.nameOf(id))).join('\n'))] : [],
		];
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
	}
}
export function addGuard<TEntity>(this:ArcDirector<TEntity>, options:GuardOptions<TEntity> = {}):ArcDirector<TEntity> {
	return this.configureFeature(GuardFeature<TEntity>, () => new GuardFeature<TEntity>(), (guards) => guards.add(options));
}

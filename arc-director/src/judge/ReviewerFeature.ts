import type { ArcRunner } from '../character/arc-runner.js';
import { showNamingText } from '../character/text-with-ids.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { FeatureTick } from '../director/Feature.js';
import type { Mind } from '../mind/mind.js';
import { getOrAdd } from '../utils/collections.js';
import { JudgeFeature } from './JudgeFeature.js';
import type { CriteriaVerdict, JudgeOptions } from './judge-types.js';
import type { JudgeVerb } from './judge-verbs.js';

export interface ReviewerOptions<TCtx = unknown> extends JudgeOptions<TCtx> {
	/** Game seconds between reviews of a runner it judges; 0 for none by the clock. Default 0. */
	reviewInterval?:number;
	/** Watches, as the judged runner sees the world: one turning true makes a review due (`'isHurt(me)'`). */
	watches?:readonly string[];
	/** Whether a Verifier's ruling on its criteria makes a review due. Default: once they are met. */
	afterCriteria?:(verdict:CriteriaVerdict)=>boolean;
}

/** Where a reviewer is with one runner. */
interface Review {
	/** Game time of its last review. */
	at:number;
	isDue:boolean;
	/** The case it last asked, so the same one is not asked again. */
	asked?:string;
	/** Each watch's last value. */
	watched:Map<string, boolean>;
	/** The Verifier's ruling that made it due. */
	verdict?:CriteriaVerdict;
	check?:AbortController;
}

/**
 * Reviewers (`addReviewer`): each looks over a runner's work in the world, as a broad code review does, and tells it each
 * `fix(what, where?)` its rules call for, waking it. A review is due by the clock (`reviewInterval`), a watch turning true,
 * or criteria a Verifier ruled on (`afterCriteria`); it is asked only once the runner is at rest, and never twice on the same case.
 */
export class ReviewerFeature<TCtx = unknown> extends JudgeFeature<TCtx, ReviewerOptions<TCtx>> {
	/** By runner id, then by judge id. */
	private readonly _reviews = new Map<string, Map<string, Review>>();
	private readonly _runners = new Map<string, ArcRunner<TCtx>>();

	protected override get verdicts():readonly JudgeVerb[] {
		return ['approve', 'fix'];
	}

	protected override get kind():string {
		return 'reviewer';
	}

	protected override get purpose():string {
		return 'You review work done in the world. You only judge.';
	}

	public override runnerAdded(runner:ArcRunner<TCtx>):void {
		this._runners.set(runner.id, runner);
	}

	public override runnerRemoved(runner:ArcRunner<TCtx>):void {
		super.runnerRemoved(runner);
		this._reviews.get(runner.id)?.forEach((review) => review.check?.abort());
		this._reviews.delete(runner.id);
		this._runners.delete(runner.id);
	}

	public override criteriaVerified(runner:ArcRunner<TCtx>, verdict:CriteriaVerdict):void {
		for (const [id, options] of this.judges) {
			if (this.isJudged(options, runner) && (options.afterCriteria ?? ((one) => one.met))(verdict)) {
				Object.assign(this.reviewOf(runner.id, id), { isDue: true, verdict });
			}
		}
	}

	public override thoughtStarts(mind:Mind<TCtx>):void {
		this._reviews.get(mind.voice.id)?.forEach((review) => {
			review.isDue ||= review.check !== undefined;
			review.check?.abort();
			review.check = undefined;
		});
	}

	public override afterMoves(tick:FeatureTick):void {
		for (const runner of this._runners.values()) {
			for (const [id, options] of this.judges) {
				if (!this.isJudged(options, runner)) {
					continue;
				}
				const review = this.reviewOf(runner.id, id);
				const interval = options.reviewInterval ?? 0;
				review.isDue ||= interval > 0 && tick.now - review.at >= interval;
				if (tick.think) {
					for (const watch of options.watches ?? []) {
						const { value } = this.director.evaluate(runner.id, watch);
						const holds = value.kind === 'bool' && value.value;
						review.isDue ||= holds && !review.watched.get(watch);
						review.watched.set(watch, holds);
					}
				}
				if (review.isDue && !review.check && this.isAtRest(runner)) {
					void this.check(id, options, runner, review);
				}
			}
		}
	}

	private reviewOf(runnerID:string, id:string):Review {
		return getOrAdd(getOrAdd(this._reviews, runnerID, () => new Map<string, Review>()), id, () => ({ at: this.director.time, isDue: false, watched: new Map() }));
	}

	/** One review of `runner`'s work, unless its case is the one it last asked. */
	private async check(id:string, options:ReviewerOptions<TCtx>, runner:ArcRunner<TCtx>, review:Review):Promise<void> {
		const check = new AbortController();
		const { verdict: ruled } = review;
		Object.assign(review, { isDue: false, at: this.director.time, check, verdict: undefined });
		const lens = runner.mind!;
		const verdict = await this.judge(id, options, {
			ask: { runner, ...ruled ? { criteria: ruled.criteria } : {} },
			verbs: this.verdicts,
			how: ['fix(what, where) for each thing that breaks a rule; else approve().'],
			lines: [
				...ruled ? [`${ruled.met ? 'Criteria met' : 'Criteria let go'}: ${showNamingText(ruled.criteria, (one) => lens.nameOf(one))}`] : [],
				...this.openLines(runner),
			],
			question: 'Report only what you saw or looked up.',
			signal: check.signal,
			isAsked: (user) => {
				const isNew = user !== review.asked;
				review.asked = user;
				return isNew;
			},
		});
		if (review.check === check) {
			review.check = undefined;
		}
		if (check.signal.aborted || !verdict) {
			return;
		}
		const fixes = this.fixesIn(verdict, runner);
		this.setFixes(id, runner.id, fixes);
		this.tellFixes(runner, fixes, 'To fix', true);
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TCtx, TEntity> {
		/**
		 * {@link ReviewerFeature}: a reviewer looks over a runner's work by its rules, by the clock, on a watch, or once a
		 * Verifier's criteria are met, and wakes it with each fix. Its `id` reconfigures the one it names; without one, another is added
		 * (`Reviewer`, `Reviewer2`).
		 */
		addReviewer(options?:ReviewerOptions<TCtx>):this;
		getReviewers():ReviewerFeature<TCtx> | undefined;
	}
}
export function addReviewer<TCtx>(this:ArcDirector<TCtx>, options:ReviewerOptions<TCtx> = {}):ArcDirector<TCtx> {
	return this.configureFeature(ReviewerFeature<TCtx>, () => new ReviewerFeature<TCtx>(), (reviewers) => reviewers.add(options));
}

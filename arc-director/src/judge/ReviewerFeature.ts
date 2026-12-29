import type { ArcRunner } from '../character/arc-runner.js';
import { namedText, showNamingText } from '../character/text-with-ids.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { FeatureTick } from '../director/Feature.js';
import type { Mind } from '../mind/mind.js';
import { getOrAdd } from '../utils/collections.js';
import { JudgeFeature } from './JudgeFeature.js';
import type { CriteriaVerdict, JudgeOptions } from './judge-types.js';
import type { JudgeVerb } from './judge-verbs.js';

export interface ReviewerOptions<TEntity = unknown> extends JudgeOptions<TEntity> {
	/** Game seconds between reviews of a runner it judges; 0 for none by the clock. Default 0. */
	reviewInterval?:number;
	/** Watches, as the judged runner sees the world: one turning true makes a review due (`'isHurt(me)'`). */
	watches?:readonly string[];
	/** Whether a Verifier's ruling on its criteria makes a review due. Default: once they are met. */
	afterCriteria?:(verdict:CriteriaVerdict)=>boolean;
	/** How many reviews in a row on one request may find fixes. Each wakes the runner, and another review follows once it rests. Past the last, fixes are told without waking, until a new request comes. Default 3. */
	rounds?:number;
}

const DEFAULT_ROUNDS = 3;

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
	/** How many reviews in a row found something to fix, while the runner was held to the same criteria. */
	round:number;
	/** Those criteria, as one string of text and ids. New criteria (for a new request) start the rounds over. */
	criteria?:string;
	check?:AbortController;
}

/**
 * Reviewers (`addReviewer`): each looks over all of a runner's work in the world, across every task it was asked, as a
 * broad code review does. It tells the runner each `fix_build(what, where?)` its rules call for, waking it. It alone judges the
 * whole: a {@link VerifierFeature} judges just the task at hand. A review is due by the clock (`reviewInterval`), a watch turning true,
 * or criteria a Verifier ruled on (`afterCriteria`); it is asked only once the runner is at rest, and never twice on the same case.
 * A review that finds something to fix is due again once the runner rests, so fixes left undone come back. That happens
 * `rounds` times in a row at most on one request. After that, fixes are told without waking, until a new request comes.
 */
export class ReviewerFeature<TEntity = unknown> extends JudgeFeature<TEntity, ReviewerOptions<TEntity>> {
	/** After the Verifier, whose rulings on criteria make a review due. */
	public override readonly order = 93;
	/** By runner id, then by judge id. */
	private readonly _reviews = new Map<string, Map<string, Review>>();
	private readonly _runners = new Map<string, ArcRunner<TEntity>>();

	protected override get verdicts():readonly JudgeVerb[] {
		return ['approve_build', 'fix_build'];
	}

	protected override get kind():string {
		return 'reviewer';
	}

	protected override get purpose():string {
		return 'You review the whole of the work done in the world, whatever task it was done for, harsh but fair: what a player would see as broken needs a fix, rule or none. You only judge.';
	}

	public override runnerAdded(runner:ArcRunner<TEntity>):void {
		this._runners.set(runner.id, runner);
	}

	public override runnerRemoved(runner:ArcRunner<TEntity>):void {
		super.runnerRemoved(runner);
		this._reviews.get(runner.id)?.forEach((review) => review.check?.abort());
		this._reviews.delete(runner.id);
		this._runners.delete(runner.id);
	}

	public override criteriaVerified(runner:ArcRunner<TEntity>, verdict:CriteriaVerdict):void {
		for (const [id, options] of this.judges) {
			if (this.isJudged(options, runner) && (options.afterCriteria ?? ((one) => one.met))(verdict)) {
				Object.assign(this.reviewOf(runner.id, id), { isDue: true, verdict });
			}
		}
	}

	public override thoughtStarts(mind:Mind<TEntity>):void {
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
		return getOrAdd(getOrAdd(this._reviews, runnerID, () => new Map<string, Review>()), id, () => ({ at: this.director.time, isDue: false, watched: new Map(), round: 0 }));
	}

	/** One review of `runner`'s work, unless its case is the one it last asked. */
	private async check(id:string, options:ReviewerOptions<TEntity>, runner:ArcRunner<TEntity>, review:Review):Promise<void> {
		const check = new AbortController();
		const { verdict: ruled } = review;
		Object.assign(review, { isDue: false, at: this.director.time, check, verdict: undefined });
		const lens = runner.mind!;
		const verdict = await this.judge(id, options, {
			ask: { runner, ...ruled ? { criteria: ruled.criteria } : {} },
			verbs: this.verdicts,
			how: ['fix_build(what, where) for each thing that breaks a rule, its what saying what is wrong and what to do ("ThingA blocks ThingB: move it aside"); approve_build() only when nothing does.'],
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
		// New criteria mean a new request, so the rounds start over.
		const held = ruled?.criteria ?? this.criteriaOf(runner.id);
		const criteria = held === undefined ? undefined : namedText(held).join('\u0000');
		if (criteria !== undefined && criteria !== review.criteria) {
			Object.assign(review, { round: 0, criteria });
		}
		review.round = fixes.length > 0 ? review.round + 1 : 0;
		const isWaking = review.round <= (options.rounds ?? DEFAULT_ROUNDS);
		// Review again once the runner rests, with these fixes shown in the case, so what it leaves undone comes back.
		review.isDue ||= fixes.length > 0 && isWaking;
		this.setFixes(id, runner.id, fixes);
		this.tellFixes(id, runner, fixes, 'To fix', isWaking);
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/**
		 * {@link ReviewerFeature}: a reviewer looks over a runner's work by its rules, by the clock, on a watch, or once a
		 * Verifier's criteria are met, and wakes it with each fix. Its `id` reconfigures the one it names; without one, another is added
		 * (`Reviewer`, `Reviewer2`).
		 */
		addReviewer(options?:ReviewerOptions<TEntity>):this;
		getReviewers():ReviewerFeature<TEntity> | undefined;
	}
}
export function addReviewer<TEntity>(this:ArcDirector<TEntity>, options:ReviewerOptions<TEntity> = {}):ArcDirector<TEntity> {
	return this.configureFeature(ReviewerFeature<TEntity>, () => new ReviewerFeature<TEntity>(), (reviewers) => reviewers.add(options));
}

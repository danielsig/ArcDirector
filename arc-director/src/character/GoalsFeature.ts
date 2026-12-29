import type { ArcDirector } from '../director/ArcDirector.js';
import { callEach } from '../director/director-types.js';
import { Feature, type FeatureTick } from '../director/Feature.js';
import type { Mind } from '../mind/mind.js';
import type { Goal, PersonaGoal } from './character-types.js';

/** What `withGoals` takes. */
export interface GoalsOptions<TEntity = unknown> {
	/** Each goal as it is reached, with the id of the mind whose goal it was: a cheer, a line on the screen. Adds a listener. */
	onReached?:(id:string, goal:Goal<TEntity>)=>void;
}

/**
 * Goals reached: each goal whose `until` is met, asked as often as minds' watches are sampled (a view per character is not
 * cheap), and each a mind finishes by its own word. Every director has it; `withGoals({ onReached })` listens.
 */
export class GoalsFeature<TEntity = unknown> extends Feature<TEntity> {
	private readonly _onReached:((id:string, goal:Goal<TEntity>)=>void)[] = [];

	public override readonly order = 80;

	public configure({ onReached }:GoalsOptions<TEntity>):this {
		if (onReached) {
			this._onReached.push(onReached);
		}
		return this;
	}

	public override goalReached(mind:Mind<TEntity>, goal:PersonaGoal):void {
		callEach('onReached', this._onReached, [mind.id, goal as Goal<TEntity>], (entry) => this.director.log(entry));
	}

	public override beforeThoughts({ think }:FeatureTick):void {
		if (!think) {
			return;
		}
		for (const mind of this.director.minds()) {
			for (const goal of mind.persona.goals.filter((g) => g.until && this.director.isMet(mind.thinkThread(), g.until as NonNullable<Goal<TEntity>['until']>))) {
				mind.finishGoal(goal);
			}
		}
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link GoalsFeature}, which every director has: `withGoals({ onReached: (id, goal) => cheer(id) })`. */
		withGoals(options:GoalsOptions<TEntity>):this;
		getGoals():GoalsFeature<TEntity> | undefined;
	}
}
export function withGoals<TEntity>(this:ArcDirector<TEntity>, options:GoalsOptions<TEntity>):ArcDirector<TEntity> {
	return this.configureFeature(GoalsFeature<TEntity>, () => new GoalsFeature<TEntity>(), (goals) => goals.configure(options));
}

import type { ArcDirector } from '../director/ArcDirector.js';
import { thoughtRecencyScale } from './think-score.js';
import { SimpleMindQueue, type SimpleMindQueueOpts } from './SimpleMindQueue.js';
import { MindScheduler, type MindQueueOpts, type ThoughtRow } from './scheduler.js';

export type PriorityMindQueueOpts = MindQueueOpts;

/** Highest watch / arc score first, then recency. */
export class PriorityMindQueue extends MindScheduler {
	public override rankScore(mindID:string, raw:number):number {
		return raw * this.recencyScale(mindID);
	}

	public recencyScale(mindID:string):number {
		const mind = this.minds.get(mindID);
		if (!mind?.thoughtOnce) {
			return 1;
		}
		return thoughtRecencyScale(mind.sinceThought, mind.rethinkInterval, this.trueScore);
	}

	protected override prune():void {
		const best = new Map<string, ThoughtRow>();
		for (const row of this.rows) {
			const prev = best.get(row.mindID);
			if (!prev || row.score > prev.score) {
				best.set(row.mindID, row);
			}
		}
		this.rows = [...best.values()];
	}

	protected override order():void {
		this.rows.sort((a, b) => this.rankScore(b.mindID, b.score) - this.rankScore(a.mindID, a.score));
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** `withQueue(new PriorityMindQueue(opts))`, the default. A director has one queue, so another `with*MindQueue` replaces it. */
		withPriorityMindQueue(opts?:PriorityMindQueueOpts):this;
		/** `withQueue(new SimpleMindQueue(opts))`: first in, first out. */
		withSimpleMindQueue(opts?:SimpleMindQueueOpts):this;
	}
}
export function withPriorityMindQueue<TEntity>(this:ArcDirector<TEntity>, opts?:PriorityMindQueueOpts):ArcDirector<TEntity> {
	return this.withQueue(new PriorityMindQueue(opts));
}
export function withSimpleMindQueue<TEntity>(this:ArcDirector<TEntity>, opts?:SimpleMindQueueOpts):ArcDirector<TEntity> {
	return this.withQueue(new SimpleMindQueue(opts));
}

export { thoughtRecencyScale } from './think-score.js';
export {
	type MayThink,
	type MindQueue,
	type MindQueueOpts,
	ThoughtReason,
	type ThoughtRow,
} from './scheduler.js';
export { SimpleMindQueue, type SimpleMindQueueOpts } from './SimpleMindQueue.js';

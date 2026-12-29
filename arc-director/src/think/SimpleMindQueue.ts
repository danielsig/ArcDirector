import { MindScheduler, type MindQueueOpts, type ThoughtRow } from './scheduler.js';

export type SimpleMindQueueOpts = MindQueueOpts;

/**
 * First come, first served. Watches still wake; they do not jump the line. A mind holds one place in it: a call that
 * scores higher than the one it waits with (heard speech behind a rethink) takes over that place.
 */
export class SimpleMindQueue extends MindScheduler {
	public override rankScore(mindID:string, raw:number):number {
		return -(this.minds.get(mindID)?.seq ?? 0);
	}

	protected override insert(row:ThoughtRow):void {
		const at = this.rows.findIndex((r) => r.mindID === row.mindID);
		if (at >= 0) {
			if (row.score > this.rows[at]!.score) {
				this.rows[at] = row;
			}
			return;
		}
		const mind = this.ensure(row.mindID);
		mind.seq = this.nextSeq;
		this.nextSeq += 1;
		this.rows.push(row);
	}

	protected override prune():void {
		const first = new Map<string, ThoughtRow>();
		for (const row of this.rows) {
			if (!first.has(row.mindID)) {
				first.set(row.mindID, row);
			}
		}
		this.rows = [...first.values()];
	}

	protected override order():void {
		this.rows.sort((a, b) => {
			const sa = this.minds.get(a.mindID)?.seq ?? 0;
			const sb = this.minds.get(b.mindID)?.seq ?? 0;
			return sa - sb;
		});
	}
}

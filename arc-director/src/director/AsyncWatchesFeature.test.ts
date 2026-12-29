import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ArcDirector } from './ArcDirector.js';
import { AsyncWatchesFeature } from './AsyncWatchesFeature.js';
import { internalsOf } from '../internals.js';
import { sleep } from '../turn.js';

/** A feature on a director that is only a clock. */
function onClock(options:{ timeoutMs?:number; queue?:number }):{ feature:AsyncWatchesFeature; clock:{ time:number } } {
	const clock = { time: 0 };
	const feature = new AsyncWatchesFeature().configure(options);
	internalsOf(feature).attach(clock as unknown as ArcDirector);
	return { feature, clock };
}

describe('AsyncWatchesFeature', () => {
	it('drops hung runs past their timeout when any question is asked, so others get their place', async () => {
		const { feature, clock } = onClock({ timeoutMs: 20, queue: 2 });
		const hung = ():Promise<boolean> => new Promise<boolean>(() => undefined);
		feature.answer('a', hung);
		feature.answer('b', hung);
		await sleep(40);
		let isAsked = false;
		clock.time = 10;
		feature.answer('c', async () => {
			isAsked = true;
			return true;
		});
		assert.equal(isAsked, true);
		await sleep(0);
		clock.time = 20;
		assert.equal(feature.answer('c', async () => true), true);
	});

	it('forgets a question no watch reads any more', async () => {
		const { feature, clock } = onClock({});
		for (let i = 0; i < 100; i++) {
			feature.answer(`q${i}`, async () => i);
		}
		await sleep(0);
		clock.time = 100;
		feature.answer('kept', async () => 1);
		feature.answer('q1', async () => 1);
		await sleep(0);
		clock.time = 200;
		feature.answer('kept', async () => 1);
		assert.equal(feature.answer('q1', async () => 1), undefined, 'asked afresh, not answered from before');
	});
});

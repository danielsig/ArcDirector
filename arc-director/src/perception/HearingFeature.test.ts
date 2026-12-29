import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { Axes } from '../world/axes.js';
import type { Vec } from '../world/world-types.js';
import { range } from '../utils/collections.js';

describe('HearingFeature', () => {
	it('reads every sound at each listener once a poll, however many sounds it hears', () => {
		const points:{ [id:string]:Vec } = Object.fromEntries(range(10).map((i) => [`C${i}`, [(i % 4) * 2, Math.floor(i / 4) * 2] as Vec]));
		let looks = 0;
		const director = new ArcDirector<string>()
			.withWorld({ find: (id:string) => (points[id] ? id : undefined), geometry: { axes: Axes.Plane, getPose: (id:string) => (points[id] ? { point: points[id], facing: [0, 1] } : undefined), getClarity: () => {
				looks++;
				return 1;
			} } })
			.withVerbs((v) => v.addStock())
			.withHearing({});
		for (const id of Object.keys(points)) {
			director.addCharacter(id, { mind: {}, kit: { verbs: ['wait'] } });
		}
		for (const id of Object.keys(points)) {
			director.getHearing()!.emit(id, { name: 'footsteps', loudness: 0.4, seconds: Infinity });
		}
		looks = 0;
		director.tick(1.1);
		const sounds = Object.keys(points).length;
		assert.ok(looks > 0 && looks < sounds * sounds * 3, `${looks} looks for ${sounds} sounds at ${sounds} listeners`);
		director.dispose();
	});
});

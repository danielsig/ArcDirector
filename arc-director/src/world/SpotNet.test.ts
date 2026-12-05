import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Axes } from './axes.js';
import { SpotNet } from './SpotNet.js';

describe('SpotNet', () => {
	const net = new SpotNet(Axes.Plane, 10, 3);

	it('names every point by the spot it lies in, each of its own name and the same again', () => {
		const names = new Set<string>();
		for (let x = -60; x <= 60; x += 5) {
			for (let z = -60; z <= 60; z += 5) {
				const name = net.nameAt([x, z]);
				names.add(name);
				const { point } = net.find(name)!.pose;
				assert.ok(Math.hypot(point[0] - x, point[1] - z) < 11, name);
				assert.equal(net.nameAt(point), name);
			}
		}
		assert.ok(names.size > 120);
	});

	it('has each neighbor on its side, and finds only spots', () => {
		const here = net.nameAt([33, -21]);
		for (const [side, next] of net.neighborsOf(here)) {
			const [a, b] = [net.find(here)!.pose.point, net.find(next)!.pose.point];
			const off = { north: a[1] - b[1], south: b[1] - a[1], east: b[0] - a[0], west: a[0] - b[0] }[side as 'north'];
			assert.ok(off > 5, side);
		}
		assert.deepEqual(['Spot0', 'Spot', 'Spot2.A1', 'Well'].map((name) => net.find(name)), Array(4).fill(undefined));
	});
});

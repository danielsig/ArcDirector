import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { svgPathLines } from './svg-path.js';

describe('svgPathLines', () => {
	it('reads straight lines, absolute and relative', () => {
		assert.deepEqual(svgPathLines('M 1 2 L 4 2 l 0 3 H 0 v -1'), [[[1, 2], [4, 2], [4, 5], [0, 5], [0, 4]]]);
	});

	it('takes pairs after a move as lines, and commas as spaces', () => {
		assert.deepEqual(svgPathLines('M1,1 2,1 2,2'), [[[1, 1], [2, 1], [2, 2]]]);
	});

	it('closes a shape back to where it began', () => {
		assert.deepEqual(svgPathLines('M 0 0 L 2 0 L 2 2 Z'), [[[0, 0], [2, 0], [2, 2], [0, 0]]]);
	});

	it('reads each move as a line of its own', () => {
		assert.equal(svgPathLines('M 0 0 L 1 0 M 5 5 L 6 5')?.length, 2);
	});

	it('reads an arc into points on its circle, ending where it says', () => {
		const [line] = svgPathLines('M 1 8 A 7 7 0 0 1 15 8')!;
		assert.deepEqual(line.at(-1), [15, 8]);
		assert.ok(line.length > 10);
		for (const [x, y] of line) {
			assert.ok(Math.abs(Math.hypot(x - 8, y - 8) - 7) < 1e-6, `${x},${y} is on the circle`);
			assert.ok(y <= 8 + 1e-6, 'the clockwise sweep from west to east goes by the north');
		}
	});

	it('reads curves into points close together, ending where they say', () => {
		const [line] = svgPathLines('M 0 0 Q 5 10 10 0 T 20 0 C 25 5 30 5 35 0 S 45 -5 50 0')!;
		assert.deepEqual(line.at(-1), [50, 0]);
		line.slice(1).forEach((point, k) => assert.ok(Math.hypot(point[0] - line[k][0], point[1] - line[k][1]) <= 1));
	});

	it('is nothing for what is not path data', () => {
		assert.equal(svgPathLines('north wall'), undefined);
		assert.equal(svgPathLines('M 1 2 L 3'), undefined);
		assert.equal(svgPathLines('M 1 2'), undefined);
		assert.equal(svgPathLines('M 0 0 L 5 5 Z 3 4'), undefined);
	});

	it('reads a huge curve or arc into a bounded number of points, ending where it says', () => {
		for (const d of ['M 0 0 Q 1e9 1e9 2e9 0', 'M 0 0 A 1e12 1e12 0 1 1 1 0']) {
			const [line] = svgPathLines(d)!;
			assert.ok(line.length <= 10_001, `${d} is ${line.length} points`);
		}
		assert.deepEqual(svgPathLines('M 0 0 Q 1e9 1e9 2e9 0')![0].at(-1), [2e9, 0]);
	});
});

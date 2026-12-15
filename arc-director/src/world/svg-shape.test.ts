import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readSvgShape, type SvgShape } from './svg-shape.js';
import { round } from '../utils/numbers.js';

/** What `svg` draws, its numbers to two places. */
function read(svg:string):SvgShape {
	const shape = readSvgShape(svg);
	assert.ok(typeof shape !== 'string', shape as string);
	return { ...shape, lines: shape.lines.map((line) => line.map((point) => point.map((v) => round(v, 2) + 0))) };
}

describe('readSvgShape', () => {
	it('turns a line about the origin or a center, and moves, scales and skews it', () => {
		const line = (transform:string):number[][] => read(`<line x1="1" y1="0" x2="2" y2="0" transform="${transform}"/>`).lines[0]!;
		assert.deepEqual(line('rotate(90)'), [[0, 1], [0, 2]]);
		assert.deepEqual(line('rotate(180 1 0)'), [[1, 0], [0, 0]]);
		assert.deepEqual(line('translate(3, 4)'), [[4, 4], [5, 4]]);
		assert.deepEqual(line('translate(3)'), [[4, 0], [5, 0]]);
		assert.deepEqual(line('scale(2 3)'), [[2, 0], [4, 0]]);
		assert.deepEqual(line('matrix(0 1 -1 0 5 5)'), [[5, 6], [5, 7]]);
		assert.deepEqual(read('<line x1="0" y1="1" x2="0" y2="2" transform="skewX(45)"/>').lines[0], [[1, 1], [2, 2]]);
	});

	it('applies a list of transforms right to left, inside the transforms of every group still open round it', () => {
		assert.deepEqual(read('<line x1="1" y1="0" x2="2" y2="0" transform="translate(10 0) rotate(90)"/>').lines[0], [[10, 1], [10, 2]]);
		const grouped = '<g transform="translate(0 5)"><g transform="scale(2)"></g><g transform="rotate(90)"><line x1="1" y1="0" x2="2" y2="0"/></g></g>';
		assert.deepEqual(read(grouped).lines[0], [[0, 6], [0, 7]]);
	});

	it('reads a rect as a box with its own size and the ways it runs, and tells an area from a line', () => {
		const turned = read('<rect x="0" y="0" width="6" height="4" transform="rotate(90 3 2)"/>');
		assert.deepEqual([turned.isArea, turned.box?.middle.map((v) => round(v, 2) + 0), turned.box?.size, turned.box?.ways.map((way) => way.map((v) => round(v, 2) + 0))], [true, [3, 2], [6, 4], [[0, 1], [-1, 0]]]);
		assert.equal(read('<rect x="0" y="0" width="6" height="1"/>').isArea, false);
		assert.equal(read('<polygon points="0,0 4,0 0,4"/>').isArea, true);
		assert.equal(read('<polyline points="0,0 4,0 0,4 0,0"/>').isArea, false);
		assert.equal(read('M 0 0 L 4 0 L 0 4 Z').isArea, true);
		assert.equal(read('M 0 0 L 4 0 L 0 4').isArea, false);
		const ellipse = read('<ellipse cx="0" cy="0" rx="4" ry="2"/>');
		assert.ok(ellipse.isArea && ellipse.lines[0]!.every(([x, y]) => Math.abs((x! / 4) ** 2 + (y! / 2) ** 2 - 1) < 0.01));
	});

	it('reads a closed path or polygon round a strip as the line down its middle, as a thin rect', () => {
		assert.deepEqual(read('<path fill-rule="evenodd" d="M 2 2 L 17 2 L 17 3 L 2 3 Z"/>').lines, [[[2, 2.5], [17, 2.5]]]);
		assert.deepEqual(read('<polygon points="4,0 5,0 5,9 4,9"/>').lines, [[[4.5, 0], [4.5, 9]]]);
		assert.equal(read('<polygon points="0,0 6,0 6,5 0,5"/>').isArea, true, 'a box wider than a strip is an area');
	});

	it('reads a shape\'s own attributes, not those of the svg round it', () => {
		assert.deepEqual(read('<svg width="100" height="100"><rect x="1" y="1" width="4" height="4"/></svg>').box?.size, [4, 4]);
	});

	it('says why when a transform does not read', () => {
		assert.match(readSvgShape('<rect x="0" y="0" width="4" height="4" transform="rotate()"/>') as string, /svg transform rotate\(\) does not read/);
		assert.match(readSvgShape('<rect x="0" y="0" width="4" height="4" transform="spin(3)"/>') as string, /svg transform spin\(3\) does not read/);
	});
});

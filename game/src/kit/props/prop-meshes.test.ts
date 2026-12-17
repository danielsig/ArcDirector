import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { propParts } from './prop-meshes';

describe('prop meshes', () => {
	it('stands every bottle on a bottle shelf, cork and all, below the board or the top over it', () => {
		const parts = propParts('bottleShelf');
		const boards = parts.filter((part) => part.key === 'shelf-board' || part.key === 'shelf-top').map((part) => part.y);
		const corks = parts.filter((part) => part.key === 'bottle-cork');
		const bottles = parts.filter((part) => part.key === 'bottle');
		assert.equal(corks.length, bottles.length);
		bottles.forEach((bottle, i) => {
			const cork = corks[i]!;
			cork.geom.computeBoundingBox();
			const top = cork.y + cork.geom.boundingBox!.max.y;
			const over = boards.filter((y) => y > bottle.y);
			assert.ok(top <= Math.min(...over), `a bottle on the board at ${bottle.y.toFixed(2)} reaches ${top.toFixed(2)}, through the board at ${Math.min(...over).toFixed(2)}`);
		});
		assert.ok(Math.max(...bottles.map((bottle) => bottle.y)) > 1.7, 'its top board holds bottles too');
	});
});

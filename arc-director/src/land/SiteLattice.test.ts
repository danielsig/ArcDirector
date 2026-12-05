import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pairOf, unpair } from '../world/pairing.js';
import { SiteLattice } from './SiteLattice.js';

describe('SiteLattice', () => {
	for (const pitch of [4, 6, 8, 16]) {
		it(`finds the nearest site of all at pitch ${pitch}, the lower cell on a tie`, () => {
			const lattice = new SiteLattice(pitch, 7);
			for (let x = -3 * pitch; x < 3 * pitch; x++) {
				for (let y = -3 * pitch; y < 3 * pitch; y++) {
					let best = -1;
					let bestDistance = Infinity;
					for (let i = -6; i <= 6; i++) {
						for (let j = -6; j <= 6; j++) {
							const cell = pairOf(i, j);
							const [sx, sy] = lattice.siteOf(cell);
							const away = (sx - x) ** 2 + (sy - y) ** 2;
							if (away < bestDistance || (away === bestDistance && cell < best)) {
								[best, bestDistance] = [cell, away];
							}
						}
					}
					assert.equal(lattice.cellAt([x, y]), best, `${x},${y}`);
				}
			}
		});
	}

	it('puts each site at whole paces inside its own square, the same for the same seed', () => {
		const [a, b, other] = [new SiteLattice(16, 3), new SiteLattice(16, 3), new SiteLattice(16, 4)];
		let differs = 0;
		for (let cell = 0; cell < 200; cell++) {
			const site = a.siteOf(cell);
			assert.deepEqual(site, b.siteOf(cell));
			assert.ok(site.every(Number.isInteger));
			assert.deepEqual(site.map((v) => Math.floor(v / 16)), unpair(cell));
			differs += Number(site.join() !== other.siteOf(cell).join());
		}
		assert.ok(differs > 150);
	});

	it('has the four cells beside a cell north, east, south and west', () => {
		const lattice = new SiteLattice(8, 0);
		assert.deepEqual(lattice.sidesOf(pairOf(2, -1)), { north: pairOf(2, -2), east: pairOf(3, -1), south: pairOf(2, 0), west: pairOf(1, -1) });
	});
});


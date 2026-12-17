import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { range } from 'arc-director/utils';
import * as THREE from 'three';
import { hazeAt, hazeOf, skyAt } from '@arc-director/kindling';
import { darknessAt, farTint, hourAt, lookAt, withFar } from './day-cycle';
import { TOWN_DAY, TOWN_LOOK } from './look';

describe('day cycle', () => {
	it('starts the town at sunset and moves on an hour every 20 s of play, round past midnight', () => {
		assert.equal(hourAt(TOWN_DAY, 0), 18.5);
		assert.equal(hourAt(TOWN_DAY, 20), 19.5);
		assert.equal(hourAt(TOWN_DAY, 20 * 6), 0.5);
	});

	it('looks at sunset as the town\'s own look, and dark enough for the lamps only from dusk to dawn', () => {
		const sunset = lookAt(TOWN_DAY, 18.5);
		assert.deepEqual([sunset.background, sunset.sky, sunset.sun?.color], [TOWN_LOOK.background, TOWN_LOOK.sky, TOWN_LOOK.sun?.color]);
		assert.deepEqual([12, 18.5, 20, 23, 3, 7].map((hour) => darknessAt(TOWN_DAY, hour) >= 0.5), [false, false, true, true, true, false]);
	});

	it('hazes the town to its sky\'s horizon at every hour, so the fog meets the sky', () => {
		for (const hour of range(96).map((i) => i / 4)) {
			const look = lookAt(TOWN_DAY, hour);
			assert.equal(look.background, look.sky?.horizon, `at ${hour}`);
		}
	});

	it('keeps the sun where it stood on the hour until the next', () => {
		assert.deepEqual(lookAt(TOWN_DAY, 13.2, 13).sun?.from, lookAt(TOWN_DAY, 13.9, 13).sun?.from);
		assert.notDeepEqual(lookAt(TOWN_DAY, 13.2, 13).sun?.from, lookAt(TOWN_DAY, 14.1, 14).sun?.from);
	});

	it('lights the far mountains as the hour lights the land: as colored at sunset, dim and blue under the moon', () => {
		const base = lookAt(TOWN_DAY, TOWN_DAY.startHour);
		assert.equal(farTint(base, base), 0xffffff);
		const night = new THREE.Color(farTint(lookAt(TOWN_DAY, 23), base));
		assert.ok(night.r + night.g + night.b < 1, `night lights them ${night.getHexString()}`);
		assert.ok(night.b > night.r, `night lights them ${night.getHexString()}, not blue`);
	});

	it('fogs the far town into the hills\' color at the horizon, the far mountains\' over them, and the sky\'s above, as the hour lights them', () => {
		const base = lookAt(TOWN_DAY, TOWN_DAY.startHour);
		const { land, mountains } = TOWN_DAY.far!;
		for (const hour of range(24)) {
			const look = withFar(TOWN_DAY, lookAt(TOWN_DAY, hour));
			const haze = hazeOf(look);
			const tint = new THREE.Color(farTint(look, base));
			// As the look keeps them: tinted, and as hex colors.
			const [hills, peaks] = [land, mountains].map(({ color }) => new THREE.Color(new THREE.Color(color).multiply(tint).getHex()));
			assert.equal(hazeAt(haze, 0).getHex(), hills!.getHex(), `at the horizon at ${hour}`);
			assert.equal(hazeAt(haze, land.top / 2).getHex(), hills!.clone().lerp(peaks!, 0.5).getHex(), `halfway up the hills at ${hour}`);
			const high = mountains.top + 0.05;
			assert.equal(hazeAt(haze, high).getHex(), skyAt(haze.horizon, haze.zenith, high).getHex(), `above the mountains at ${hour}`);
		}
	});
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { range } from 'arc-director/utils';
import * as THREE from 'three';
import { hazeAt, hazeOf, skyAt } from '@arc-director/kindling';
import { darknessAt, farTint, hourAt, isMoonUp, lightFrom, lookAt, sunAt, withFar } from './day-cycle';
import { TOWN_DAY, TOWN_LOOK } from './look';

describe('day cycle', () => {
	it('starts the town at sunset and moves on an hour every 40 s of play, round past midnight, or on from an hour it was set to', () => {
		assert.equal(hourAt(TOWN_DAY, 0), 18.5);
		assert.equal(hourAt(TOWN_DAY, 40), 19.5);
		assert.equal(hourAt(TOWN_DAY, 40 * 6), 0.5);
		assert.equal(hourAt(TOWN_DAY, 40 * 2, 23), 1);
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

	it('raises the sun in the east, stands it highest in the south at its noon and sets it in the west', () => {
		const path = { latitude: 40, declination: 0, noon: 12 };
		const [dawn, noon, dusk, midnight] = [6, 12, 18, 0].map((hour) => sunAt(path, hour));
		assert.ok(Math.abs(dawn!.y) < 1e-9 && dawn!.x > 0.99, 'up in the east at 6');
		assert.ok(Math.abs(dusk!.y) < 1e-9 && dusk!.x < -0.99, 'down in the west at 18');
		assert.ok(Math.abs(noon!.x) < 1e-9 && noon!.z > 0, 'due south at noon');
		assert.ok(Math.abs(Math.asin(noon!.y) - THREE.MathUtils.degToRad(50)) < 1e-9, 'as high as the latitude leaves it');
		assert.ok(midnight!.y < 0, 'under the ground at midnight');
	});

	it('lights the land from the sun by day and from the full moon opposite it by night, the moon going east to west', () => {
		const path = TOWN_DAY.sunPath;
		const sun = sunAt(path, 15);
		assert.deepEqual(lightFrom(path, 15), sun);
		const [evening, small, morning] = [21, 1, 3].map((hour) => lightFrom(path, hour));
		assert.ok(evening!.x > 0 && morning!.x < 0, 'in the east at 21, in the west at 3');
		assert.ok(small!.y > evening!.y && small!.y > morning!.y && small!.z > 0, 'highest in the south at midnight past noon');
		assert.deepEqual([12, 19, 21, 3, 7].map((hour) => isMoonUp(path, hour)), [false, false, true, true, false]);
		for (const hour of range(96).map((i) => i / 4)) {
			assert.ok(lightFrom(path, hour).y > 0.05, `from above the ground at ${hour}`);
		}
	});

	it('moves the light on with every moment, not only between the looks', () => {
		assert.notDeepEqual(lookAt(TOWN_DAY, 23).sun?.from, lookAt(TOWN_DAY, 23.1).sun?.from);
		assert.notDeepEqual(lookAt(TOWN_DAY, 1).sun?.from, lookAt(TOWN_DAY, 3).sun?.from);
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

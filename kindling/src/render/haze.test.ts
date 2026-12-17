import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { hazeAt, skyAt } from './haze.js';
import { hazeOf } from './Renderer.js';

describe('haze', () => {
	const look = { background: 0x808080, fogNear: 10, fogFar: 30, exposure: 1, hemiSky: 0, hemiGround: 0, hemiIntensity: 0, fillColor: 0, fillIntensity: 0 };

	it('fogs into the near land at and below the horizon, the far mountains above it, and the sky above them, blending smoothly', () => {
		const sky = { zenith: 0x203060, horizon: 0xd0a080, land: { color: 0x304020, top: 0.2 }, mountains: { color: 0x8080a0, top: 0.5 } };
		const haze = hazeOf({ ...look, sky });
		assert.equal(hazeAt(haze, 0).getHex(), 0x304020);
		assert.equal(hazeAt(haze, -0.5).getHex(), 0x304020);
		const between = new THREE.Color(0x304020).lerp(new THREE.Color(0x8080a0), 0.5);
		assert.equal(hazeAt(haze, 0.1).getHex(), between.getHex(), 'halfway up the land, halfway to the mountains');
		assert.equal(hazeAt(haze, 0.6).getHex(), skyAt(new THREE.Color(0xd0a080), new THREE.Color(0x203060), 0.6).getHex());
		assert.equal(hazeAt(haze, 1).getHex(), 0x203060);
		const steps = [...Array(101).keys()].map((i) => hazeAt(haze, i / 100));
		const jump = Math.max(...steps.slice(1).map((c, i) => Math.abs(c.r - steps[i]!.r) + Math.abs(c.g - steps[i]!.g) + Math.abs(c.b - steps[i]!.b)));
		assert.ok(jump < 0.06, `no edge: the haze changes at most ${jump} in a hundredth of the way up`);
	});

	it('fogs into the background\'s one color where a look has no sky, and into the horizon\'s low where it names no land', () => {
		assert.equal(hazeAt(hazeOf(look), 0.7).getHex(), 0x808080);
		assert.equal(hazeAt(hazeOf({ ...look, sky: { zenith: 0x203060, horizon: 0xd0a080 } }), -0.2).getHex(), 0xd0a080);
	});
});

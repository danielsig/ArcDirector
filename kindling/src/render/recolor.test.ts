import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { recolorColor, recolorMaterial, recolorVertices, releaseRecolor, type RecolorRule } from './recolor.js';
import { ToonMaterial } from './ToonMaterial.js';

const CREAM_TO_SAGE:RecolorRule = { from: 0xdcae83, to: 0x7a9a6a, threshold: 0.08, amount: 1 };

/** How far apart two colors are, channel by channel in sRGB bytes. */
function apart(a:THREE.Color, b:THREE.ColorRepresentation):number {
	const c = new THREE.Color(b);
	return Math.max(...[a.r - c.r, a.g - c.g, a.b - c.b].map((d) => Math.abs(d))) * 255;
}

describe('recolor', () => {
	it('turns the from color into the to color', () => {
		assert.ok(apart(recolorColor(0xdcae83, [CREAM_TO_SAGE]), 0x7a9a6a) < 2);
	});

	it('leaves colors far from the from color as they are', () => {
		assert.ok(apart(recolorColor(0x2050c0, [CREAM_TO_SAGE]), 0x2050c0) < 1);
	});

	it('keeps a shade of the from color a shade of the to color', () => {
		const darker = recolorColor(0xc89c72, [CREAM_TO_SAGE]);
		const to = new THREE.Color(0x7a9a6a);
		assert.ok(darker.g > darker.r && darker.g < to.g);
	});

	it('moves only as far as amount says', () => {
		const half = recolorColor(0xdcae83, [{ ...CREAM_TO_SAGE, amount: 0.5 }]);
		assert.ok(apart(half, 0xdcae83) > 10 && apart(half, 0x7a9a6a) > 10);
	});

	it('leaves a spot its mask gives 0', () => {
		const masked:RecolorRule = { ...CREAM_TO_SAGE, mask: (u) => (u < 0.5 ? 0 : 1) };
		assert.ok(apart(recolorColor(0xdcae83, [masked], 0.2, 0.5), 0xdcae83) < 1);
		assert.ok(apart(recolorColor(0xdcae83, [masked], 0.8, 0.5), 0x7a9a6a) < 2);
	});

	it('recolors vertex colors in place', () => {
		const geo = new THREE.BufferGeometry();
		const cream = new THREE.Color(0xdcae83);
		const blue = new THREE.Color(0x2050c0);
		geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0], 3));
		geo.setAttribute('color', new THREE.Float32BufferAttribute([cream.r, cream.g, cream.b, blue.r, blue.g, blue.b], 3));
		recolorVertices(geo, [CREAM_TO_SAGE]);
		const colors = geo.getAttribute('color');
		assert.ok(apart(new THREE.Color().fromBufferAttribute(colors, 0), 0x7a9a6a) < 2);
		assert.ok(apart(new THREE.Color().fromBufferAttribute(colors, 1), 0x2050c0) < 1);
	});

	it('refuses a masked rule on a geometry with no uv', () => {
		const geo = new THREE.BufferGeometry();
		geo.setAttribute('color', new THREE.Float32BufferAttribute([1, 1, 1], 3));
		assert.throws(() => recolorVertices(geo, [{ ...CREAM_TO_SAGE, mask: () => 1 }]));
	});

	it('shares one copy among callers with equal rules, and disposes it when the last hands it back', () => {
		const own = new ToonMaterial({ color: 0xdcae83 });
		const a = recolorMaterial(own, [CREAM_TO_SAGE]);
		const b = recolorMaterial(own, [{ ...CREAM_TO_SAGE }]);
		assert.equal(a, b);
		assert.notEqual(a, own);
		assert.ok(apart(a.color, 0x7a9a6a) < 2);
		assert.ok(apart(own.color, 0xdcae83) < 1);
		assert.notEqual(recolorMaterial(own, [{ ...CREAM_TO_SAGE, to: 0x6a86a8 }]), a);
		let disposed = 0;
		a.addEventListener('dispose', () => disposed++);
		releaseRecolor(a);
		assert.equal(disposed, 0);
		releaseRecolor(b);
		assert.equal(disposed, 1);
		assert.notEqual(recolorMaterial(own, [CREAM_TO_SAGE]), a);
	});

	it('gives the material itself for no rules', () => {
		const own = new ToonMaterial();
		assert.equal(recolorMaterial(own, []), own);
	});
});

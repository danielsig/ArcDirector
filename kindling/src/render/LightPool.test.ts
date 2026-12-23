import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { LightPool } from './LightPool.js';

const focus = new THREE.Vector3();

/** A point light `x` m east of the focus, reaching 10 m. */
function lamp(scene:THREE.Scene, x:number, intensity = 10):THREE.PointLight {
	const light = new THREE.PointLight(0xffffff, intensity, 10);
	light.position.set(x, 1, 0);
	scene.add(light);
	scene.updateMatrixWorld();
	return light;
}

/** The point lights three would count: visible, under visible parents. */
function counted(scene:THREE.Scene):number {
	let n = 0;
	scene.traverseVisible((o) => {
		n += o instanceof THREE.PointLight ? 1 : 0;
	});
	return n;
}

describe('LightPool', () => {
	it('keeps the scene at its slot count, a light added taking a free slot', () => {
		const scene = new THREE.Scene();
		const pool = new LightPool();
		pool.update(scene, focus, 0, { slots: 4, shadows: 0 });
		assert.equal(counted(scene), 4);
		const a = lamp(scene, 1);
		pool.update(scene, focus, 0.01, { slots: 4, shadows: 0 });
		assert.equal(a.visible, true);
		assert.equal(counted(scene), 4);
		assert.equal(pool.spares.length, 3);
	});

	it('gives no slot to a light whose reach does not touch the view, however near', () => {
		const scene = new THREE.Scene();
		const pool = new LightPool();
		const behind = lamp(scene, -12);
		const ahead = lamp(scene, 30, 1);
		// Looking east from the focus: the lamp 12 m west, reaching 10 m, lies wholly behind.
		const eye = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
		eye.lookAt(1, 0, 0);
		eye.updateMatrixWorld();
		const view = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(eye.projectionMatrix, eye.matrixWorldInverse));
		pool.update(scene, focus, 0, { slots: 1, shadows: 0, view });
		assert.deepEqual([behind.visible, ahead.visible], [false, true]);
	});

	it('gives the slots to the nearest and brightest, and the rest wait for one to free up', () => {
		const scene = new THREE.Scene();
		const pool = new LightPool();
		const near = lamp(scene, 1);
		const bright = lamp(scene, 6, 100);
		const far = lamp(scene, 6);
		pool.update(scene, focus, 0, { slots: 2, shadows: 0 });
		assert.deepEqual([near.visible, bright.visible, far.visible], [true, true, false]);
		assert.equal(pool.waiting, 1);
		assert.equal(counted(scene), 2);
		near.userData.wantsSlot = false;
		pool.update(scene, focus, 0.01, { slots: 2, shadows: 0 });
		assert.deepEqual([near.visible, bright.visible, far.visible], [false, true, true]);
		assert.equal(counted(scene), 2);
	});

	it('ranks again only a few times a second, and keeps a slot from a light only a little better', () => {
		const scene = new THREE.Scene();
		const pool = new LightPool();
		const a = lamp(scene, 2);
		const b = lamp(scene, 3);
		pool.update(scene, focus, 0, { slots: 1, shadows: 0 });
		assert.deepEqual([a.visible, b.visible], [true, false]);
		a.position.x = 3.2;
		b.position.x = 3;
		scene.updateMatrixWorld();
		pool.update(scene, focus, 0.5, { slots: 1, shadows: 0 });
		assert.deepEqual([a.visible, b.visible], [true, false], 'a little nearer is not enough');
		a.position.x = 9;
		scene.updateMatrixWorld();
		pool.update(scene, focus, 0.6, { slots: 1, shadows: 0 });
		assert.deepEqual([a.visible, b.visible], [true, false], 'not ranked again yet');
		pool.update(scene, focus, 0.8, { slots: 1, shadows: 0 });
		assert.deepEqual([a.visible, b.visible], [false, true]);
	});

	it('keeps its slot count as lights light, the fog changes and lights are added, the nearest taking the slots', () => {
		const scene = new THREE.Scene();
		scene.fog = new THREE.Fog(0, 10, 40);
		const pool = new LightPool();
		const lamps = [...Array(9).keys()].map((i) => lamp(scene, i));
		pool.update(scene, focus, 0, { slots: 4, shadows: 0 });
		assert.deepEqual(lamps.map((l) => l.visible), [true, true, true, true, false, false, false, false, false]);
		scene.fog.far = 400;
		const more = [...Array(20).keys()].map((i) => lamp(scene, 20 + i));
		pool.update(scene, focus, 1, { slots: 4, shadows: 0 });
		assert.equal(pool.size, 4);
		assert.equal(pool.lit, 4);
		assert.equal(pool.waiting, 25);
		assert.equal(counted(scene), 4);
		assert.ok(more.every((l) => !l.visible));
	});

	it('ranks a light that reaches far over a small one as far off', () => {
		const scene = new THREE.Scene();
		const pool = new LightPool();
		const candle = lamp(scene, 5);
		candle.distance = 1;
		const torch = lamp(scene, 5);
		torch.distance = 11;
		pool.update(scene, focus, 0, { slots: 1, shadows: 0 });
		assert.deepEqual([candle.visible, torch.visible], [false, true]);
	});

	it('ranks a dim glow that barely falls off over a bright light faded out far off', () => {
		const scene = new THREE.Scene();
		const pool = new LightPool();
		const glow = lamp(scene, 7, 5);
		Object.assign(glow, { distance: 4.5, decay: 0.05 });
		const torch = lamp(scene, 21, 48);
		Object.assign(torch, { distance: 11, decay: 1.3 });
		pool.update(scene, focus, 0, { slots: 1, shadows: 0 });
		assert.deepEqual([glow.visible, torch.visible], [true, false]);
	});

	it('keeps a free slot for each shadow its lights leave', () => {
		const scene = new THREE.Scene();
		const pool = new LightPool();
		const plain = [lamp(scene, 1), lamp(scene, 2), lamp(scene, 3)];
		const shadowed = lamp(scene, 4);
		shadowed.userData.wantsShadow = true;
		pool.update(scene, focus, 0, { slots: 4, shadows: 2 });
		assert.equal(pool.lit, 3, 'the shadowed light takes the place of a spare kept for a shadow');
		assert.deepEqual([...plain.map((l) => l.visible), shadowed.visible], [true, true, false, true]);
		assert.equal(pool.spares.length, 1);
	});

	it('takes the slot count it is given, as a setting changes it', () => {
		const scene = new THREE.Scene();
		const pool = new LightPool();
		for (let i = 0; i < 30; i++) {
			lamp(scene, i);
		}
		pool.update(scene, focus, 0, { slots: 16, shadows: 0 });
		assert.equal(counted(scene), 16);
		pool.update(scene, focus, 0.01, { slots: 24, shadows: 0 });
		assert.equal(pool.lit, 24);
		assert.equal(counted(scene), 24);
	});

	it('hides a light that wants no slot, so three does not count it', () => {
		const scene = new THREE.Scene();
		const pool = new LightPool();
		const off = lamp(scene, 1);
		off.userData.wantsSlot = false;
		pool.update(scene, focus, 0, { slots: 2, shadows: 0 });
		assert.equal(off.visible, false);
		assert.equal(counted(scene), 2);
	});

	it('takes no light under something hidden, which three would not count', () => {
		const scene = new THREE.Scene();
		const pool = new LightPool();
		const holder = new THREE.Group();
		scene.add(holder);
		holder.add(new THREE.PointLight(0xffffff, 10, 10));
		holder.visible = false;
		pool.update(scene, focus, 0, { slots: 2, shadows: 0 });
		assert.equal(pool.lit, 0);
		assert.equal(counted(scene), 2);
	});
});

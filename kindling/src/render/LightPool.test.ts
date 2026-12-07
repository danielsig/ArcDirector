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
		pool.update(scene, focus, 0, { slots: 4, max: 32, shadows: 0 });
		assert.equal(counted(scene), 4);
		const a = lamp(scene, 1);
		pool.update(scene, focus, 0.01, { slots: 4, max: 32, shadows: 0 });
		assert.equal(a.visible, true);
		assert.equal(counted(scene), 4);
		assert.equal(pool.spares.length, 3);
	});

	it('gives the slots to the nearest and brightest, and the rest wait for one to free up', () => {
		const scene = new THREE.Scene();
		const pool = new LightPool();
		const near = lamp(scene, 1);
		const bright = lamp(scene, 6, 100);
		const far = lamp(scene, 6);
		pool.update(scene, focus, 0, { slots: 2, max: 2, shadows: 0 });
		assert.deepEqual([near.visible, bright.visible, far.visible], [true, true, false]);
		assert.equal(pool.waiting, 1);
		assert.equal(counted(scene), 2);
		near.userData.wantsSlot = false;
		pool.update(scene, focus, 0.01, { slots: 2, max: 2, shadows: 0 });
		assert.deepEqual([near.visible, bright.visible, far.visible], [false, true, true]);
		assert.equal(counted(scene), 2);
	});

	it('ranks again only a few times a second, and keeps a slot from a light only a little better', () => {
		const scene = new THREE.Scene();
		const pool = new LightPool();
		const a = lamp(scene, 2);
		const b = lamp(scene, 3);
		pool.update(scene, focus, 0, { slots: 1, max: 1, shadows: 0 });
		assert.deepEqual([a.visible, b.visible], [true, false]);
		a.position.x = 3.2;
		b.position.x = 2;
		scene.updateMatrixWorld();
		pool.update(scene, focus, 0.5, { slots: 1, max: 1, shadows: 0 });
		assert.deepEqual([a.visible, b.visible], [true, false], 'a little nearer is not enough');
		a.position.x = 9;
		scene.updateMatrixWorld();
		pool.update(scene, focus, 0.6, { slots: 1, max: 1, shadows: 0 });
		assert.deepEqual([a.visible, b.visible], [true, false], 'not ranked again yet');
		pool.update(scene, focus, 0.8, { slots: 1, max: 1, shadows: 0 });
		assert.deepEqual([a.visible, b.visible], [false, true]);
	});

	it('grows by 8 at a time when more lights matter than it has slots, up to its cap', () => {
		const scene = new THREE.Scene();
		const pool = new LightPool();
		for (let i = 0; i < 9; i++) {
			lamp(scene, i);
		}
		pool.update(scene, focus, 0, { slots: 8, max: 32, shadows: 0 });
		assert.equal(pool.size, 16);
		assert.equal(counted(scene), 16);
		for (let i = 0; i < 20; i++) {
			lamp(scene, i);
		}
		pool.update(scene, focus, 0.01, { slots: 8, max: 24, shadows: 0 });
		assert.equal(pool.size, 24);
		assert.equal(pool.lit, 24);
		assert.equal(pool.waiting, 5);
		assert.equal(counted(scene), 24);
	});

	it('does not grow for lights whose reach ends outside the fog', () => {
		const scene = new THREE.Scene();
		scene.fog = new THREE.Fog(0, 10, 40);
		const pool = new LightPool();
		lamp(scene, 1);
		lamp(scene, 2);
		lamp(scene, 80);
		pool.update(scene, focus, 0, { slots: 2, max: 32, shadows: 0 });
		assert.equal(pool.size, 2);
		assert.equal(pool.waiting, 1);
	});

	it('keeps a free slot for each shadow its lights leave, and grows for the lights that need one', () => {
		const scene = new THREE.Scene();
		const pool = new LightPool();
		const plain = [lamp(scene, 1), lamp(scene, 2), lamp(scene, 3)];
		const shadowed = lamp(scene, 4);
		shadowed.userData.wantsShadow = true;
		pool.update(scene, focus, 0, { slots: 4, max: 4, shadows: 2 });
		assert.equal(pool.lit, 3, 'the shadowed light takes the place of a spare kept for a shadow');
		assert.deepEqual([...plain.map((l) => l.visible), shadowed.visible], [true, true, false, true]);
		assert.equal(pool.spares.length, 1);
		pool.update(scene, focus, 1, { slots: 4, max: 32, shadows: 2 });
		assert.equal(pool.size, 12);
		assert.equal(pool.lit, 4);
	});

	it('grows only once the shaders for its larger count are built, which it has built with that count standing', async () => {
		const scene = new THREE.Scene();
		let built = ():void => undefined;
		let standing = 0;
		const pool = new LightPool((s) => {
			standing = counted(s);
			return new Promise<void>((done) => (built = done));
		});
		for (let i = 0; i < 9; i++) {
			lamp(scene, i);
		}
		pool.update(scene, focus, 0, { slots: 8, max: 32, shadows: 0 });
		pool.build(scene);
		assert.equal(standing, 16);
		assert.equal(pool.size, 8);
		assert.equal(counted(scene), 8, 'the stand-ins are gone again');
		built();
		await Promise.resolve();
		pool.update(scene, focus, 1, { slots: 8, max: 32, shadows: 0 });
		assert.equal(pool.size, 16);
		assert.equal(pool.lit, 9);
		assert.equal(counted(scene), 16);
	});

	it('hides a light that wants no slot, so three does not count it', () => {
		const scene = new THREE.Scene();
		const pool = new LightPool();
		const off = lamp(scene, 1);
		off.userData.wantsSlot = false;
		pool.update(scene, focus, 0, { slots: 2, max: 2, shadows: 0 });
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
		pool.update(scene, focus, 0, { slots: 2, max: 2, shadows: 0 });
		assert.equal(pool.lit, 0);
		assert.equal(counted(scene), 2);
	});
});

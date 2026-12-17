import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { createMountains } from '../kit/land/mountains';
import { backdropReach, hangMoon } from './SkyClock';

describe('SkyClock', () => {
	it('hangs the moon inside the backdrop\'s mountains, so the backdrop is fitted to the camera as it was and stays behind the town', () => {
		const backdrop = new THREE.Group();
		backdrop.add(createMountains(-0.5, 0xf2b877));
		const before = backdropReach(backdrop);
		const moon = new THREE.Mesh(new THREE.CircleGeometry(1, 8), new THREE.MeshBasicMaterial());
		hangMoon(backdrop, moon, { x: 0.4, y: 0.7, z: 0.5 });
		assert.ok(before > 50, `the mountains reach ${before} m`);
		assert.equal(backdropReach(backdrop), before);
		hangMoon(backdrop, moon, undefined);
		assert.equal(backdropReach(backdrop), before, 'a hidden moon counts no more than a shown one');
		const orders:number[] = [];
		backdrop.traverse((node) => node !== moon && orders.push(node.renderOrder));
		assert.ok(orders.every((order) => moon.renderOrder < order), 'the moon is painted first, behind the mountains');
	});
});

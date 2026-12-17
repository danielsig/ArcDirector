import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { fitBackdrop } from './Renderer.js';

describe('backdrop', () => {
	it('stands round the eye within its far, the way to each of its points unchanged, and painted under all the camera draws', () => {
		const backdrop = new THREE.Group();
		backdrop.renderOrder = -1;
		const range = new THREE.Group();
		const peak = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
		peak.position.set(0, 40, -110);
		range.add(peak);
		backdrop.add(range);
		const eye = new THREE.PerspectiveCamera(60, 1, 0.1, 48);
		eye.position.set(30, 2, 50);
		eye.updateMatrixWorld();
		fitBackdrop(backdrop, eye);
		backdrop.updateMatrixWorld(true);
		const seen = peak.getWorldPosition(new THREE.Vector3()).sub(eye.position);
		assert.ok(seen.length() < eye.far, `it stands ${seen.length()} m off`);
		assert.ok(seen.normalize().distanceTo(new THREE.Vector3(0, 40, -110).normalize()) < 1e-6, 'it is seen the way it was made');
		assert.deepEqual([peak.material.depthTest, peak.material.depthWrite], [false, false]);
		assert.equal(range.renderOrder, -1, 'a group in it is drawn before the world too');
	});
});

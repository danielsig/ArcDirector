import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { copyShaderPatches, insertAfterChunk, patchSceneShader, patchShader, shaderPatchKeys, sharedPatchKeys } from './shader.js';

describe('insertAfterChunk', () => {
	it('inserts GLSL after a documented include', () => {
		const src = '#include <common>\nvoid main() {}\n';
		const out = insertAfterChunk(src, 'common', 'uniform float uTime;');
		assert.equal(out, '#include <common>\nuniform float uTime;\nvoid main() {}\n');
	});

	it('throws when the chunk token is missing', () => {
		assert.throws(
			() => insertAfterChunk('void main() {}', 'color_fragment', '/* x */'),
			/Missing shader chunk: color_fragment/,
		);
	});
});

describe('copyShaderPatches', () => {
	it('keeps a scene-only edit scene-only on the copy', () => {
		const from = new THREE.MeshBasicMaterial();
		const to = new THREE.MeshBasicMaterial();
		patchShader(from, 'shared', () => {});
		patchSceneShader(from, 'ao', () => {});
		copyShaderPatches(from, to);
		assert.deepEqual(shaderPatchKeys(to), ['shared', 'ao']);
		assert.deepEqual(sharedPatchKeys(to), ['shared']);
	});
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { PreviewMaterialKind, previewMaterial, previewRecipe } from './preview-material.js';
import { underInk } from './OutlinePass.js';
import { patchSceneShader, patchShader, shaderPatchKeys } from './shader.js';
import { ToonMaterial } from './ToonMaterial.js';

/** One material of every kind a preview carries, each with settings off their defaults. */
function everyKind():THREE.Material[] {
	const ring = new THREE.ShaderMaterial({
		vertexShader: 'void main() { gl_Position = vec4(position, 1.0); }',
		fragmentShader: 'uniform vec3 uBand; uniform float uWidth; uniform vec2 uAt; void main() { gl_FragColor = vec4(uBand * uWidth, uAt.x); }',
		uniforms: { uBand: { value: new THREE.Color(0x3355ff) }, uWidth: { value: 0.5 }, uAt: { value: new THREE.Vector2(1, 2) } },
		transparent: true,
		depthWrite: false,
		polygonOffset: true,
		polygonOffsetFactor: -2,
	});
	underInk(ring);
	return [
		new ToonMaterial({ color: 0x8a5530, pattern: 'plank', patternScale: 0.25, patternInk: 0.55, sideDark: 0.5, side: THREE.DoubleSide, shadowSide: THREE.DoubleSide }),
		new ToonMaterial({ color: 0x6e6f74, pattern: 'brick', patternScale: 0.2, topScale: 0.25, brickLength: 0.5, topAxis: { x: 1, z: 0 }, emissive: 0x2244aa, emissiveIntensity: 0.12 }),
		new ToonMaterial({ color: 0xc48a4e, pattern: 'stone', polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4, outline: false }),
		new ToonMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthWrite: false, outline: false, bands: [0.85, 1], rim: 0.3, shade: 0x8899ff }),
		new ToonMaterial({ color: 0x3f7a2e, pattern: 'meadow', vertexColors: true, alphaTest: 0.3 }),
		new ToonMaterial({ pattern: 'thatch' }),
		new THREE.MeshBasicMaterial({ color: 0x2a2622, vertexColors: true, fog: false, toneMapped: false, side: THREE.DoubleSide, colorWrite: false }),
		new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
		new THREE.MeshLambertMaterial({ color: 0xdddddd, alphaTest: 0.28, side: THREE.DoubleSide, emissive: 0x110000 }),
		new THREE.MeshStandardMaterial({ color: 0x999999, roughness: 0.82, metalness: 0.04, shadowSide: THREE.FrontSide }),
		new THREE.SpriteMaterial({ color: 0xffeecc, transparent: true, depthWrite: false, toneMapped: false, rotation: 0.4 }),
		ring,
	];
}

describe('previewMaterial', () => {
	it('draws every kind as the material its recipe was taken from', () => {
		for (const source of everyKind()) {
			const recipe = previewRecipe(source)!;
			const rebuilt = previewMaterial(JSON.parse(JSON.stringify(recipe)));
			assert.deepEqual(previewRecipe(rebuilt), recipe, recipe.name || `${recipe.kind}`);
			assert.equal(rebuilt.constructor, source.constructor);
		}
	});

	it('keeps a toon surface off the ink as it was', () => {
		const glass = new ToonMaterial({ transparent: true, outline: false });
		const rebuilt = previewMaterial(previewRecipe(glass)!) as ToonMaterial;
		assert.equal(rebuilt.outline, false);
		assert.equal(rebuilt.blending, glass.blending);
	});

	it('takes each shader edit from a material that has it, and leaves out its scene\'s own', () => {
		const wet = new ToonMaterial();
		patchShader(wet, 'wet', () => {});
		const source = new ToonMaterial();
		patchShader(source, 'wet', () => {});
		patchSceneShader(source, 'ao', () => {});
		const rebuilt = previewMaterial(previewRecipe(source)!, {}, [wet]);
		assert.deepEqual(shaderPatchKeys(rebuilt), [...shaderPatchKeys(new ToonMaterial()), 'wet']);
	});

	it('refuses a recipe with a shader edit no source has, as exported from older code', () => {
		const recipe = { ...previewRecipe(new ToonMaterial())!, patches: ['toon', 'wang:16'] };
		assert.throws(() => previewMaterial(recipe, {}, []), /wang:16/);
	});

	it('carries no material it could not draw again', () => {
		assert.equal(previewRecipe(new THREE.ShaderMaterial({ uniforms: { uMap: { value: new THREE.Texture() } } })), undefined);
		assert.equal(previewRecipe(new THREE.PointsMaterial()), undefined);
		assert.equal(previewRecipe(new THREE.MeshToonMaterial()), undefined);
		assert.equal(previewRecipe(new ToonMaterial())?.kind, PreviewMaterialKind.Toon);
	});
});

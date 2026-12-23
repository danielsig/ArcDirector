import * as THREE from 'three';

export type ShaderInsert = {
	id:string;
	/** Public Three.js chunk name, e.g. `color_fragment` or `common`. */
	chunk:string;
	glsl:string;
};

export type ShaderUniforms = { [name:string]:THREE.IUniform };

/** Insert `glsl` immediately after `#include <chunk>`. Throws if the token is missing. */
export function insertAfterChunk(shader:string, chunk:string, glsl:string):string {
	const token = `#include <${chunk}>`;
	const i = shader.indexOf(token);
	if (i < 0) {
		throw new Error(`Missing shader chunk: ${chunk}`);
	}
	const at = i + token.length;
	return `${shader.slice(0, at)}\n${glsl}${shader.slice(at)}`;
}

function insertInProgram(shader:{ vertexShader:string; fragmentShader:string }, chunk:string, glsl:string):void {
	const token = `#include <${chunk}>`;
	const inFrag = shader.fragmentShader.includes(token);
	const inVert = shader.vertexShader.includes(token);
	if (!inFrag && !inVert) {
		throw new Error(`Missing shader chunk: ${chunk}`);
	}
	if (inFrag) {
		shader.fragmentShader = insertAfterChunk(shader.fragmentShader, chunk, glsl);
	}
	if (inVert) {
		shader.vertexShader = insertAfterChunk(shader.vertexShader, chunk, glsl);
	}
}

type ShaderSource = THREE.WebGLProgramParametersWithUniforms;

/** Each material's shader edits, by key, in the order they stack. */
const patched = new WeakMap<THREE.Material, Map<string, (shader:ShaderSource)=>void>>();

/**
 * Stack a shader edit on `material`: earlier patches run first, and `key` joins its program cache key.
 * A `key` already on the material is skipped, so shared materials can be patched per use.
 */
export function patchShader(material:THREE.Material, key:string, patch:(shader:ShaderSource)=>void):void {
	let keys = patched.get(material);
	if (keys?.has(key)) {
		return;
	}
	if (!keys) {
		keys = new Map();
		patched.set(material, keys);
	}
	keys.set(key, patch);
	const prev = material.onBeforeCompile;
	const prevKey = material.customProgramCacheKey.bind(material);
	material.onBeforeCompile = (shader, renderer) => {
		prev.call(material, shader, renderer);
		patch(shader);
	};
	material.customProgramCacheKey = () => `${prevKey()}|${key}`;
	material.needsUpdate = true;
}

/**
 * Stacks the shader edits of `from` named in `keys` (all of them when omitted) on `to` too, in order, skipping keys `to`
 * has: a copy draws as its source does.
 */
export function copyShaderPatches(from:THREE.Material, to:THREE.Material, keys?:readonly string[]):void {
	for (const [key, patch] of patched.get(from) ?? []) {
		if (keys && !keys.includes(key)) {
			continue;
		}
		if (sceneOnly.get(from)?.has(key)) {
			patchSceneShader(to, key, patch);
		}
		else {
			patchShader(to, key, patch);
		}
	}
}

/** Each material's shader edits that only its own scene draws with ({@link patchSceneShader}), by key. */
const sceneOnly = new WeakMap<THREE.Material, Set<string>>();

/**
 * Stacks a shader edit on `material` as {@link patchShader} does, one that only its own scene draws with (data baked for
 * that scene, or a fix to how it plays there), so a scene preview leaves it out.
 */
export function patchSceneShader(material:THREE.Material, key:string, patch:(shader:ShaderSource)=>void):void {
	patchShader(material, key, patch);
	let keys = sceneOnly.get(material);
	if (!keys) {
		keys = new Set();
		sceneOnly.set(material, keys);
	}
	keys.add(key);
}

/** The keys of `material`'s shader edits a copy of it elsewhere draws with: all but its scene's own, in the order they stack. */
export function sharedPatchKeys(material:THREE.Material):string[] {
	return shaderPatchKeys(material).filter((key) => !sceneOnly.get(material)?.has(key));
}

/** The keys of `material`'s shader edits ({@link patchShader}), in the order they stack. */
export function shaderPatchKeys(material:THREE.Material):string[] {
	return [...patched.get(material)?.keys() ?? []];
}

/** Patch a built-in Three material. Inserts run only after documented `#include <chunk>` tokens. Stacks like {@link patchShader}. */
export function applyShaderFeatures(
	material:THREE.Material,
	inserts:ShaderInsert[],
	uniforms?:ShaderUniforms,
):void {
	patchShader(material, inserts.map((s) => s.id).join('|'), (shader) => {
		for (const ins of inserts) {
			insertInProgram(shader, ins.chunk, ins.glsl);
		}
		if (uniforms) {
			Object.assign(shader.uniforms, uniforms);
		}
	});
}

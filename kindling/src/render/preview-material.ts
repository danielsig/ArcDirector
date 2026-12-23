import * as THREE from 'three';
import { ToonMaterial, type PatternFrame, type ToonPattern } from './ToonMaterial.js';
import { copyShaderPatches, shaderPatchKeys, sharedPatchKeys } from './shader.js';
import type { XZ } from '../core/xz.js';

/** The kinds of material a scene preview carries: Kindling's toon, three's unlit, Lambert, standard and sprite ones, and plain shaders. */
export enum PreviewMaterialKind {
	Toon = 'toon',
	Basic = 'basic',
	Lambert = 'lambert',
	Standard = 'standard',
	Sprite = 'sprite',
	Shader = 'shader',
}

/** A {@link ToonMaterial}'s own settings, as {@link PreviewMaterial} keeps them. */
export interface PreviewToon {
	bands:number[];
	shade:number;
	rim:number;
	pattern:ToonPattern;
	patternFrame:PatternFrame;
	patternScale:number;
	topScale:number;
	brickLength:number;
	topAxis:XZ;
	patternInk:number;
	sideDark:number;
	bump:number;
	outline:boolean;
}

/** A shader uniform's value as a preview keeps it: a number, a color, or a vector's parts. */
export type PreviewUniform = number | boolean | { color:number } | { vector:number[] };

/** A `ShaderMaterial`'s own program, as {@link PreviewMaterial} keeps it. */
export interface PreviewShader {
	vertexShader:string;
	fragmentShader:string;
	uniforms:{ [name:string]:PreviewUniform };
	lights:boolean;
}

/** How a custom blend adds a surface to what is behind it (three's blend equation and factors). */
export interface PreviewBlend {
	equation:THREE.BlendingEquation;
	src:THREE.BlendingSrcFactor;
	dst:THREE.BlendingDstFactor;
	srcAlpha:THREE.BlendingSrcFactor | null;
	dstAlpha:THREE.BlendingDstFactor | null;
}

/**
 * How a material in a scene preview draws: its settings as plain data, written into the preview's files beside its
 * maps (which travel as the file's own) and read back by {@link previewMaterial}. Its shader edits travel as their
 * keys ({@link patchShader}), taken back from materials that have them.
 */
export interface PreviewMaterial {
	kind:PreviewMaterialKind;
	name:string;
	color:number;
	opacity:number;
	transparent:boolean;
	alphaTest:number;
	depthWrite:boolean;
	depthTest:boolean;
	colorWrite:boolean;
	side:THREE.Side;
	shadowSide?:THREE.Side;
	vertexColors:boolean;
	fog:boolean;
	toneMapped:boolean;
	blending:THREE.Blending;
	/** With `CustomBlending`: how it blends. */
	blend?:PreviewBlend;
	polygonOffset?:{ factor:number; units:number };
	emissive?:number;
	emissiveIntensity?:number;
	roughness?:number;
	metalness?:number;
	/** A sprite's turn on screen, in radians. */
	rotation?:number;
	defines:{ [name:string]:string | number | boolean };
	toon?:PreviewToon;
	shader?:PreviewShader;
	/** Keys of its shader edits, in the order they stack. */
	patches:string[];
}

/** The maps a preview's material draws with, as the preview's file holds them. */
export interface PreviewMaps {
	map?:THREE.Texture | null;
	normalMap?:THREE.Texture | null;
}

type Lit = THREE.MeshToonMaterial | THREE.MeshLambertMaterial | THREE.MeshStandardMaterial;

function kindOf(material:THREE.Material):PreviewMaterialKind | undefined {
	if (material instanceof ToonMaterial) {
		return PreviewMaterialKind.Toon;
	}
	if (material instanceof THREE.MeshBasicMaterial) {
		return PreviewMaterialKind.Basic;
	}
	if (material instanceof THREE.MeshLambertMaterial) {
		return PreviewMaterialKind.Lambert;
	}
	if (material instanceof THREE.MeshStandardMaterial) {
		return PreviewMaterialKind.Standard;
	}
	if (material instanceof THREE.SpriteMaterial) {
		return PreviewMaterialKind.Sprite;
	}
	if (material instanceof THREE.ShaderMaterial && !(material instanceof THREE.RawShaderMaterial)) {
		return PreviewMaterialKind.Shader;
	}
	return undefined;
}

/** `value` as a preview keeps it; nothing for one it cannot keep (a texture). */
function uniformOf(value:unknown):PreviewUniform | undefined {
	if (typeof value === 'number' || typeof value === 'boolean') {
		return value;
	}
	if (value instanceof THREE.Color) {
		return { color: value.getHex() };
	}
	if (value instanceof THREE.Vector2 || value instanceof THREE.Vector3 || value instanceof THREE.Vector4) {
		return { vector: value.toArray() };
	}
	return undefined;
}

function uniformValue(value:PreviewUniform):unknown {
	if (typeof value !== 'object') {
		return value;
	}
	if ('color' in value) {
		return new THREE.Color(value.color);
	}
	const [x = 0, y = 0, z, w] = value.vector;
	return w !== undefined ? new THREE.Vector4(x, y, z, w) : z !== undefined ? new THREE.Vector3(x, y, z) : new THREE.Vector2(x, y);
}

function shaderOf(material:THREE.ShaderMaterial):PreviewShader | undefined {
	const uniforms:PreviewShader['uniforms'] = {};
	for (const [name, { value }] of Object.entries(material.uniforms)) {
		const kept = uniformOf(value);
		if (kept === undefined) {
			return undefined;
		}
		uniforms[name] = kept;
	}
	return { vertexShader: material.vertexShader, fragmentShader: material.fragmentShader, uniforms, lights: material.lights };
}

/** How `material` draws, as a scene preview keeps it; nothing for a kind it does not carry (points, lines, a shader reading textures). */
export function previewRecipe(material:THREE.Material):PreviewMaterial | undefined {
	const kind = kindOf(material);
	if (!kind) {
		return undefined;
	}
	const m = material as THREE.MeshBasicMaterial & Partial<Lit> & Partial<THREE.SpriteMaterial>;
	const recipe:PreviewMaterial = {
		kind,
		name: m.name,
		color: m.color?.getHex() ?? 0xffffff,
		opacity: m.opacity,
		transparent: m.transparent,
		alphaTest: m.alphaTest,
		depthWrite: m.depthWrite,
		depthTest: m.depthTest,
		colorWrite: m.colorWrite,
		side: m.side,
		vertexColors: m.vertexColors,
		fog: m.fog,
		toneMapped: m.toneMapped,
		blending: m.blending,
		defines: { ...m.defines as PreviewMaterial['defines'] },
		patches: sharedPatchKeys(m),
	};
	if (m.blending === THREE.CustomBlending) {
		recipe.blend = { equation: m.blendEquation, src: m.blendSrc, dst: m.blendDst, srcAlpha: m.blendSrcAlpha, dstAlpha: m.blendDstAlpha };
	}
	if (m.shadowSide !== null) {
		recipe.shadowSide = m.shadowSide;
	}
	if (m.polygonOffset) {
		recipe.polygonOffset = { factor: m.polygonOffsetFactor, units: m.polygonOffsetUnits };
	}
	if (m.emissive) {
		recipe.emissive = m.emissive.getHex();
		recipe.emissiveIntensity = m.emissiveIntensity;
	}
	if (m instanceof THREE.MeshStandardMaterial) {
		recipe.roughness = m.roughness;
		recipe.metalness = m.metalness;
	}
	if (m instanceof THREE.SpriteMaterial) {
		recipe.rotation = m.rotation;
	}
	if (m instanceof THREE.ShaderMaterial) {
		recipe.shader = shaderOf(m);
		if (!recipe.shader) {
			return undefined;
		}
	}
	if (m instanceof ToonMaterial) {
		recipe.toon = {
			bands: m.bands,
			shade: m.shade.getHex(),
			rim: m.rim,
			pattern: m.pattern,
			patternFrame: m.patternFrame,
			patternScale: m.patternScale,
			topScale: m.topScale,
			brickLength: m.brickLength,
			topAxis: m.topAxis,
			patternInk: m.patternInk,
			sideDark: m.sideDark,
			bump: m.bump,
			outline: m.outline,
		};
	}
	return recipe;
}

function build(recipe:PreviewMaterial, maps:PreviewMaps):THREE.Material {
	const { toon, shader } = recipe;
	const common = { name: recipe.name, color: recipe.color, map: maps.map ?? null, transparent: recipe.transparent };
	const normalMap = maps.normalMap ?? null;
	switch (recipe.kind) {
		case PreviewMaterialKind.Toon:
			return new ToonMaterial({ ...common, ...toon, normalMap });
		case PreviewMaterialKind.Basic:
			return new THREE.MeshBasicMaterial(common);
		case PreviewMaterialKind.Lambert:
			return new THREE.MeshLambertMaterial({ ...common, normalMap });
		case PreviewMaterialKind.Standard:
			return new THREE.MeshStandardMaterial({ ...common, normalMap, roughness: recipe.roughness, metalness: recipe.metalness });
		case PreviewMaterialKind.Sprite:
			return new THREE.SpriteMaterial({ ...common, rotation: recipe.rotation });
		case PreviewMaterialKind.Shader:
			return new THREE.ShaderMaterial({
				name: recipe.name,
				transparent: recipe.transparent,
				vertexShader: shader?.vertexShader,
				fragmentShader: shader?.fragmentShader,
				lights: shader?.lights,
				uniforms: Object.fromEntries(Object.entries(shader?.uniforms ?? {}).map(([name, value]) => [name, { value: uniformValue(value) }])),
			});
	}
}

/**
 * A material drawn as `recipe` says, with `maps`; each of its shader edits taken from the first of `patchSources` that
 * has it (by key). Throws when an edit is on none of them: the preview was exported from code that has changed since.
 */
export function previewMaterial(recipe:PreviewMaterial, maps:PreviewMaps = {}, patchSources:readonly THREE.Material[] = []):THREE.Material {
	const m = build(recipe, maps) as THREE.MeshBasicMaterial & Partial<Lit>;
	m.opacity = recipe.opacity;
	m.alphaTest = recipe.alphaTest;
	m.depthWrite = recipe.depthWrite;
	m.depthTest = recipe.depthTest;
	m.colorWrite = recipe.colorWrite;
	m.side = recipe.side;
	m.shadowSide = recipe.shadowSide ?? null;
	m.vertexColors = recipe.vertexColors;
	m.fog = recipe.fog;
	m.toneMapped = recipe.toneMapped;
	m.blending = recipe.blending;
	if (recipe.blend) {
		const { equation, src, dst, srcAlpha, dstAlpha } = recipe.blend;
		Object.assign(m, { blendEquation: equation, blendSrc: src, blendDst: dst, blendSrcAlpha: srcAlpha, blendDstAlpha: dstAlpha });
	}
	m.polygonOffset = !!recipe.polygonOffset;
	m.polygonOffsetFactor = recipe.polygonOffset?.factor ?? 0;
	m.polygonOffsetUnits = recipe.polygonOffset?.units ?? 0;
	if (m.emissive && recipe.emissive !== undefined) {
		m.emissive.setHex(recipe.emissive);
		m.emissiveIntensity = recipe.emissiveIntensity ?? 1;
	}
	m.defines = { ...m.defines, ...recipe.defines };
	for (const key of recipe.patches) {
		const source = patchSources.find((s) => shaderPatchKeys(s).includes(key));
		if (source) {
			copyShaderPatches(source, m, [key]);
		}
	}
	const missing = recipe.patches.filter((key) => !shaderPatchKeys(m).includes(key));
	if (missing.length > 0) {
		throw new Error(`preview exported with shader edits its patch sources no longer have: ${missing.join(', ')}; export it again`);
	}
	m.needsUpdate = true;
	return m;
}

import * as THREE from 'three';

/**
 * One color swap: colors near `from` take on `to`, each keeping its own offset from `from` (folds, shading, weave), so
 * a shirt dyed keeps its creases. Nearness is in OKLab, by hue and chroma, lightness counting a third.
 */
export interface RecolorRule {
	from:THREE.ColorRepresentation;
	to:THREE.ColorRepresentation;
	/** How near `from` a color must be to move: colors within 0.6 of it move fully, fading to none at 1.4 of it. */
	threshold:number;
	/** How far a color in reach moves toward its new one, 0 to 1. */
	amount:number;
	/** How much of the swap each spot takes, 0 to 1, by its texture coordinates (the mesh's `uv`). Omitted is everywhere. */
	mask?:(u:number, v:number)=>number;
}

type Lab = [number, number, number];

/** A rule ready to apply: its colors in OKLab. */
interface Swap {
	from:Lab;
	to:Lab;
	threshold:number;
	amount:number;
	mask:((u:number, v:number)=>number) | undefined;
}

/** How much lightness counts toward nearness, against hue and chroma. */
const LIGHTNESS_WEIGHT = 0.35;
/** How much of a color's hue and chroma offset from `from` it keeps on `to`: less, so a dye reads as one color. */
const CHROMA_KEPT = 0.5;

function swapsOf(rules:readonly RecolorRule[]):Swap[] {
	const color = new THREE.Color();
	return rules.map((rule) => ({
		from: labOf(color.set(rule.from)),
		to: labOf(color.set(rule.to)),
		threshold: rule.threshold,
		amount: rule.amount,
		mask: rule.mask,
	}));
}

/** OKLab of a linear sRGB color. */
function labOf(c:{ r:number; g:number; b:number }, out:Lab = [0, 0, 0]):Lab {
	const l = Math.cbrt(0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b);
	const m = Math.cbrt(0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b);
	const s = Math.cbrt(0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b);
	out[0] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
	out[1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
	out[2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
	return out;
}

/** `out` set to the linear sRGB of an OKLab color, each channel held to 0–1. */
function setFromLab(out:{ r:number; g:number; b:number }, [L, a, b]:Lab):void {
	const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
	const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
	const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
	out.r = THREE.MathUtils.clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, 0, 1);
	out.g = THREE.MathUtils.clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193478 * s, 0, 1);
	out.b = THREE.MathUtils.clamp(-0.0041960863 * l - 0.7034186367 * m + 1.707614701 * s, 0, 1);
}

const lab:Lab = [0, 0, 0];
const moved:Lab = [0, 0, 0];

/** Applies `swaps` in order to the linear color `c` at texture spot (`u`, `v`). */
function swapColor(c:{ r:number; g:number; b:number }, swaps:readonly Swap[], u:number, v:number):void {
	for (const swap of swaps) {
		const [L, a, b] = labOf(c, lab);
		const { from, to, threshold } = swap;
		const near = Math.hypot(a - from[1], b - from[2], LIGHTNESS_WEIGHT * (L - from[0]));
		const reach = THREE.MathUtils.clamp(1 - (near - 0.6 * threshold) / (0.8 * threshold), 0, 1);
		const w = swap.amount * reach * (reach > 0 && swap.mask ? swap.mask(u, v) : 1);
		if (w <= 0) {
			continue;
		}
		moved[0] = L + (to[0] - from[0]) * w;
		moved[1] = a + (to[1] + CHROMA_KEPT * (a - from[1]) - a) * w;
		moved[2] = b + (to[2] + CHROMA_KEPT * (b - from[2]) - b) * w;
		setFromLab(c, moved);
	}
}

/** `color` (at texture spot `u`, `v`, for rules with a mask) with `rules` applied, in order. */
export function recolorColor(color:THREE.ColorRepresentation, rules:readonly RecolorRule[], u = 0, v = 0):THREE.Color {
	const out = new THREE.Color(color);
	swapColor(out, swapsOf(rules), u, v);
	return out;
}

/**
 * Applies `rules` to the vertex colors of `geometry` (its `color` attribute, alpha untouched), for meshes painted per
 * vertex: built once, so merged and instanced meshes keep drawing as one. A rule with a mask reads the geometry's `uv`.
 */
export function recolorVertices(geometry:THREE.BufferGeometry, rules:readonly RecolorRule[]):void {
	const colors = geometry.getAttribute('color');
	const uv = geometry.getAttribute('uv');
	if (!colors) {
		throw new Error('recolorVertices: the geometry has no vertex colors');
	}
	if (!uv && rules.some((rule) => rule.mask)) {
		throw new Error('recolorVertices: a masked rule needs the geometry\'s uv');
	}
	const swaps = swapsOf(rules);
	const c = { r: 0, g: 0, b: 0 };
	for (let i = 0; i < colors.count; i++) {
		c.r = colors.getX(i);
		c.g = colors.getY(i);
		c.b = colors.getZ(i);
		swapColor(c, swaps, uv?.getX(i) ?? 0, uv?.getY(i) ?? 0);
		colors.setXYZ(i, c.r, c.g, c.b);
	}
	colors.needsUpdate = true;
}

const SRGB_TO_LINEAR = Float32Array.from({ length: 256 }, (element, i) => {
	const c = i / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

function linearToSRGB(c:number):number {
	return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
}

/**
 * Applies `swaps` to RGBA bytes, `width` × `height` from the image's top row, in sRGB or linear. A pixel's texture
 * spot runs down from the top unless the texture is flipped on upload (`flipY`).
 */
function swapPixels(data:Uint8ClampedArray, width:number, height:number, swaps:readonly Swap[], srgb:boolean, flipY:boolean):void {
	const c = { r: 0, g: 0, b: 0 };
	const decode = (byte:number):number => (srgb ? SRGB_TO_LINEAR[byte]! : byte / 255);
	const encode = (value:number):number => Math.round((srgb ? linearToSRGB(value) : value) * 255);
	for (let y = 0; y < height; y++) {
		const v = flipY ? 1 - (y + 0.5) / height : (y + 0.5) / height;
		for (let x = 0; x < width; x++) {
			const i = (y * width + x) * 4;
			if (data[i + 3] === 0) {
				continue;
			}
			c.r = decode(data[i]!);
			c.g = decode(data[i + 1]!);
			c.b = decode(data[i + 2]!);
			swapColor(c, swaps, (x + 0.5) / width, v);
			data[i] = encode(c.r);
			data[i + 1] = encode(c.g);
			data[i + 2] = encode(c.b);
		}
	}
}

/** `map` baked anew with `swaps`, its settings kept; `undefined` where there is no canvas to draw it on (a headless run). */
function bakedMap(map:THREE.Texture, swaps:readonly Swap[]):THREE.Texture | undefined {
	const image = map.image as (CanvasImageSource & { width:number; height:number }) | undefined;
	if (typeof OffscreenCanvas === 'undefined' || !image?.width || !image.height) {
		return undefined;
	}
	const canvas = new OffscreenCanvas(image.width, image.height);
	const context = canvas.getContext('2d')!;
	context.drawImage(image, 0, 0);
	const pixels = context.getImageData(0, 0, image.width, image.height);
	swapPixels(pixels.data, image.width, image.height, swaps, map.colorSpace === THREE.SRGBColorSpace, map.flipY);
	context.putImageData(pixels, 0, 0);
	const baked = map.clone();
	baked.source = new THREE.Source(canvas);
	baked.needsUpdate = true;
	return baked;
}

/** What a recolored material changes: its map if it has one, else its color. */
interface Painted {
	map?:THREE.Texture | null;
	color?:THREE.Color;
}

/** A recolored copy of a material, shared by everyone who asked for the same material and rules, and its baked map. */
interface Recolored {
	key:string;
	material:THREE.Material & Painted;
	baked:THREE.Texture | undefined;
	users:number;
}

const recolored = new Map<string, Recolored>();
const recoloredBy = new Map<THREE.Material, Recolored>();
/** A number for each mask function, so equal rules with the same mask share a copy. */
const maskIDs = new WeakMap<(u:number, v:number)=>number, number>();
let nextMaskID = 0;

/** The same text for rules that recolor alike: colors, numbers, and each mask by which function it is. */
function rulesKey(rules:readonly RecolorRule[]):string {
	const color = new THREE.Color();
	return rules.map((rule) => {
		let mask = '';
		if (rule.mask) {
			if (!maskIDs.has(rule.mask)) {
				maskIDs.set(rule.mask, nextMaskID++);
			}
			mask = String(maskIDs.get(rule.mask));
		}
		return `${color.set(rule.from).getHexString()}>${color.set(rule.to).getHexString()}:${rule.threshold}:${rule.amount}:${mask}`;
	}).join('|');
}

/**
 * `material` recolored by `rules`: a copy with its map baked anew, or with no map its color, shared by every caller
 * with the same material and rules, so twenty characters dyed alike draw from one texture. No rules give `material`
 * itself. Hand each copy back to {@link releaseRecolor} when done with it; the last one back is disposed.
 */
export function recolorMaterial<M extends THREE.Material>(material:M, rules:readonly RecolorRule[]):M {
	if (rules.length === 0) {
		return material;
	}
	const key = `${material.uuid}|${rulesKey(rules)}`;
	let entry = recolored.get(key);
	if (!entry) {
		const swaps = swapsOf(rules);
		const copy:THREE.Material & Painted = material.clone();
		const baked = copy.map ? bakedMap(copy.map, swaps) : undefined;
		if (baked) {
			copy.map = baked;
		}
		else if (!copy.map && copy.color) {
			swapColor(copy.color, swaps, 0, 0);
		}
		entry = { key, material: copy, baked, users: 0 };
		recolored.set(key, entry);
		recoloredBy.set(copy, entry);
	}
	entry.users++;
	return entry.material as unknown as M;
}

/** Hands back a material {@link recolorMaterial} gave; the last one back is disposed, its baked map with it. Any other material is left alone. */
export function releaseRecolor(material:THREE.Material):void {
	const entry = recoloredBy.get(material);
	if (!entry || --entry.users > 0) {
		return;
	}
	recolored.delete(entry.key);
	recoloredBy.delete(material);
	entry.baked?.dispose();
	material.dispose();
}

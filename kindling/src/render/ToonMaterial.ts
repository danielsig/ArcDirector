import * as THREE from 'three';
import { patchCapsuleShadows } from './capsule-shadows.js';
import { underInk } from './OutlinePass.js';
import { copyShaderPatches, patchShader } from './shader.js';
import { fogIntoHaze } from './haze.js';
import type { XZ } from '../core/xz.js';
import { clamp } from '../core/math.js';

/**
 * Drawn surface detail. Most are computed from world position so they need no texture or UVs: sides read the pattern
 * upright; tops lay it along the slope (roofs) or flat (floors). `door` is drawn over the mesh's UVs instead, 0–1
 * across and up the leaf, so it swings with it: upright boards from foot to head. `beam` and `post` are one piece of
 * wood with its grain along it, with no seams or joints: level on its sides for a beam, upright for a post.
 */
export type ToonPattern = 'none' | 'brick' | 'plank' | 'thatch' | 'stone' | 'meadow' | 'door' | 'beam' | 'post';

const PATTERN_ID:Record<ToonPattern, number> = { none: 0, brick: 1, plank: 2, thatch: 3, stone: 4, meadow: 5, door: 6, beam: 7, post: 8 };

/** How deep each pattern's bump is unless set, in courses: mortar, stone gaps and board seams sink; the rest stay flat. */
const BUMP_DEPTH:Record<ToonPattern, number> = { none: 0, brick: 0.06, plank: 0.04, thatch: 0, stone: 0.06, meadow: 0, door: 0, beam: 0, post: 0 };

/**
 * Where a pattern is laid: `world` over world position, so neighbors line up; `part` over each part's own frame, kept
 * on its geometry by {@link keepPatternFrame}, so boards follow a part however it is turned and survive merging.
 */
export type PatternFrame = 'world' | 'part';

/** The attribute that holds a part's own frame: lowercase, so it comes back from a glTF file as it went in. */
export const PATTERN_FRAME = 'toonframe';

/** Keeps `geo`'s own frame for patterns laid by `part` ({@link PatternFrame}): a copy of where each vertex stands now. */
export function keepPatternFrame(geo:THREE.BufferGeometry):THREE.BufferGeometry {
	if (!geo.getAttribute(PATTERN_FRAME)) {
		geo.setAttribute(PATTERN_FRAME, geo.getAttribute('position').clone());
	}
	return geo;
}

export type ToonMaterialParameters = THREE.MeshToonMaterialParameters & {
	/** Light levels from shadow to lit, each 0–1. Default three bands. */
	bands?:number[];
	/** Multiplies the unlit side (sky and ambient light), for hue-shifted shadows. */
	shade?:THREE.ColorRepresentation;
	/** Back-light rim strength, 0 for none. */
	rim?:number;
	pattern?:ToonPattern;
	/** Where the pattern is laid. Default `world`. */
	patternFrame?:PatternFrame;
	/** Meters per pattern course (one brick, board, straw row or stone); for `door`, one board's width in UV units. */
	patternScale?:number;
	/**
	 * How far the pattern's seams, joints and mortar sink below its faces, in meters, as light falls on them: the normal
	 * is bent by the slope of the pattern's height, and each light is shaded by what the height puts between, with no
	 * texture. Default a share of `patternScale` by pattern (none for `door`, `beam`, `post`, `thatch`, `meadow`); 0
	 * leaves it out of the shader.
	 */
	bump?:number;
	/** Meters per course on upward faces. Default `patternScale`. Match it to tread depth and tile size so tops line up. */
	topScale?:number;
	/** Brick length in meters, staggered by half each course. Default two side courses. */
	brickLength?:number;
	/** Direction courses count along on flat tops (rows run across it). Default +z. Stairs point it uphill so each tread continues the brick course below it. */
	topAxis?:XZ;
	/** How dark pattern lines are, 0 (none) to 1 (black). */
	patternInk?:number;
	/** Darkens a face as its normal's Y approaches 0. 0 leaves it, 1 is black on a vertical face. */
	sideDark?:number;
	/** Drawn with ink outlines by the renderer. Off for grass, foliage and other noisy surfaces. */
	outline?:boolean;
};

const DEFAULT_BANDS = [0.42, 0.74, 1];
const ramps = new Map<string, THREE.DataTexture>();

/** A cached 1×N ramp with hard steps, for `gradientMap`; its `userData.bands` keeps `bands`. */
export function toonRamp(bands:number[] = DEFAULT_BANDS):THREE.DataTexture {
	const key = bands.join(',');
	let tex = ramps.get(key);
	if (!tex) {
		const data = new Uint8Array(bands.map((b) => Math.round(clamp(b, 0, 1) * 255)));
		tex = new THREE.DataTexture(data, bands.length, 1, THREE.RedFormat);
		tex.minFilter = THREE.NearestFilter;
		tex.magFilter = THREE.NearestFilter;
		tex.generateMipmaps = false;
		tex.userData.bands = [...bands];
		tex.needsUpdate = true;
		ramps.set(key, tex);
	}
	return tex;
}

const TOON_VERTEX = `
#if TOON_PATTERN > 0
{
	vec4 toonWorld = vec4(transformed, 1.0);
	vec3 toonNormal = objectNormal;
	#ifdef USE_INSTANCING
		toonWorld = instanceMatrix * toonWorld;
		toonNormal = mat3(instanceMatrix) * toonNormal;
	#endif
	vToonWorld = (modelMatrix * toonWorld).xyz;
	vToonNormal = normalize(mat3(modelMatrix) * toonNormal);
	#if TOON_PATTERN == 6
		vToonUv = uv;
	#endif
	#ifdef TOON_LOCAL
		vToonLocal = toonframe;
	#endif
}
#endif
`;

const TOON_COMMON_VERTEX = `
#if TOON_PATTERN > 0
varying vec3 vToonWorld;
varying vec3 vToonNormal;
#endif
#if TOON_PATTERN == 6
varying vec2 vToonUv;
#endif
#ifdef TOON_LOCAL
attribute vec3 toonframe;
varying vec3 vToonLocal;
#endif
`;

const TOON_COMMON_FRAGMENT = `
uniform vec3 uToonShade;
uniform float uToonRim;
#if TOON_PATTERN > 0
uniform float uPatternScale;
uniform float uPatternTopScale;
uniform float uBrickLength;
uniform vec2 uTopAxis;
uniform float uPatternInk;
uniform float uSideDark;
varying vec3 vToonWorld;
varying vec3 vToonNormal;
#if TOON_PATTERN == 6
varying vec2 vToonUv;
#endif
#ifdef TOON_LOCAL
varying vec3 vToonLocal;
#endif

float toonHash(vec2 p) {
	return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

// 1 on a line of half-width w (in pattern units) around distance d, antialiased.
float toonLine(float d, float w) {
	float fw = fwidth(d);
	return 1.0 - smoothstep(w - fw, w + fw, d);
}

// A band from a to b along x, antialiased.
float toonBand(float x, float a, float b) {
	float fw = fwidth(x);
	return smoothstep(a - fw, a + fw, x) * (1.0 - smoothstep(b - fw, b + fw, x));
}

// Every pattern gives x: tone, y: line, z: height (1 standing proud, 0 sunk deepest, for bump), w: warmth (-1 grayer,
// 1 warmer).
vec4 toonBrick(vec2 p, float len) {
	float row = floor(p.y);
	p.x += mod(row, 2.0) * len * 0.5;
	vec2 cell = vec2(floor(p.x / len), row);
	vec2 f = vec2(fract(p.x / len) * len, fract(p.y));
	float d = min(min(f.x, len - f.x), min(f.y, 1.0 - f.y));
	return vec4(0.92 + 0.16 * toonHash(cell), toonLine(d, 0.06), smoothstep(0.0, 0.1, d) * (0.8 + 0.2 * smoothstep(0.1, 0.45, d)), 0.0);
}

// Where board k's edge runs at along: a little off the grid and wavering, so boards look cut by hand.
float toonEdge(float k, float along) {
	return k + 0.16 * (toonHash(vec2(k, 11.0)) - 0.5) + 0.04 * sin(along * 0.9 + k * 2.7);
}

// The board a point at y falls in, one about every unit: x its index, y how far across it (0 to 1), z its width.
vec3 toonCourse(float y, float along) {
	float row = floor(y);
	row += y < toonEdge(row, along) ? -1.0 : (y >= toonEdge(row + 1.0, along) ? 1.0 : 0.0);
	float lo = toonEdge(row, along);
	float hi = toonEdge(row + 1.0, along);
	return vec3(row, (y - lo) / (hi - lo), hi - lo);
}

// One painted board, across 0 to 1 over its width and along its length in widths: its own tone and warmth, a few
// long grain strokes that wave and part round a knot (a dark oval in rings), a light bevel along its far edge and a
// dark crease along its near one, so it reads as a rounded plank.
vec4 toonBoard(float across, float along, float id) {
	float pick = toonHash(vec2(id, 1.3));
	float span = 6.0;
	float cell = floor(along / span + pick);
	float hasKnot = step(0.5, toonHash(vec2(id, cell)));
	vec2 knot = vec2(0.3 + 0.4 * toonHash(vec2(cell, id + 2.0)), (cell - pick + 0.3 + 0.4 * toonHash(vec2(cell, id + 5.0))) * span);
	float dist = length(vec2((across - knot.x) * 1.5, (along - knot.y) * 0.9));
	float part = hasKnot * 0.45 * exp(-dist * dist * 2.5) * sign(across - knot.x);
	float g = across * 2.6 + 0.2 * sin(along * 0.4 + id * 6.1) + 0.08 * sin(along * 1.3 + id * 3.7) + part;
	float core = hasKnot * (1.0 - smoothstep(0.1, 0.1 + fwidth(dist), dist));
	float rings = hasKnot * toonBand(dist, 0.1, 0.34) * toonLine(abs(fract(dist * 8.0) - 0.5), 0.1);
	float line = max(0.5 * toonLine(abs(fract(g) - 0.5), 0.04), max(core, 0.6 * rings));
	float tone = (0.84 + 0.24 * toonHash(vec2(id, 2.9))) * (1.0 + 0.22 * toonBand(across, 0.78, 0.92) - 0.18 * toonBand(across, 0.06, 0.18));
	return vec4(tone * (1.0 - 0.25 * core), line, 1.0, 2.0 * toonHash(vec2(id, 4.1)) - 1.0);
}

// Boards along x, one per unit of y, each painted as toonBoard has it, with dark seams and rarer butt joints.
vec4 toonPlank(vec2 p) {
	float row = floor(p.y);
	float across = fract(p.y);
	float len = 8.0 + 6.0 * toonHash(vec2(row, 7.0));
	float sx = p.x + toonHash(vec2(row, 3.0)) * len;
	float board = floor(sx / len);
	float joint = min(fract(sx / len), 1.0 - fract(sx / len)) * len;
	float seam = min(across, 1.0 - across);
	vec4 wood = toonBoard(across, p.x, toonHash(vec2(board, row)) * 97.0);
	wood.y = max(wood.y, max(toonLine(seam, 0.07), 0.8 * toonLine(joint, 0.06)));
	// Seams sunk, butt joints shallower.
	wood.z = smoothstep(0.0, 0.12, seam) * mix(0.4, 1.0, smoothstep(0.0, 0.1, joint));
	wood.w *= 0.5;
	return wood;
}

// Lengthwise grain along x over a beam or post of one piece: no seams or joints.
vec4 toonBeam(vec2 p) {
	float g = p.y * 2.6 + 0.25 * sin(p.x * 0.45 + p.y * 1.3) + 0.1 * sin(p.x * 1.4 + p.y * 3.1);
	return vec4(0.96 + 0.06 * sin(p.y * 1.9 + p.x * 0.3), 0.5 * toonLine(abs(fract(g) - 0.5), 0.04), 1.0, 0.0);
}

// Upright boards from foot to head over UVs 0–1 across and up a door leaf, in boards across (p.x).
vec4 toonDoor(vec2 p) {
	vec3 course = toonCourse(p.x, p.y);
	float seam = min(course.y, 1.0 - course.y) * course.z;
	vec4 wood = toonBoard(1.0 - course.y, p.y / course.z, course.x * 7.3 + 3.0);
	wood.y = max(wood.y, toonLine(seam, 0.05));
	wood.z = smoothstep(0.0, 0.1, seam);
	return wood;
}

// Straw courses, one per unit of y with y rising uphill: ragged strand tips hang over
// the course below, and each course darkens where the next one overlaps it.
vec4 toonThatch(vec2 p) {
	float col = floor(p.x * 8.0);
	float y = p.y + 0.28 * toonHash(vec2(col, floor(p.y)));
	float row = floor(y);
	float f = fract(y);
	float strand = abs(fract(p.x * 8.0) - 0.5);
	float pick = toonHash(vec2(col, row + 5.0));
	float tone = (1.1 - 0.38 * smoothstep(0.35, 1.0, f)) * (0.9 + 0.18 * pick);
	float line = max(toonLine(f, 0.05), 0.45 * toonLine(strand, 0.1) * step(0.55, pick) * smoothstep(0.15, 0.6, f));
	// Each course thickest at its tips, thinning up under the next.
	return vec4(tone, line, 1.0 - 0.7 * f, 0.0);
}

float toonValue(vec2 p) {
	vec2 i = floor(p);
	vec2 f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	return mix(
		mix(toonHash(i), toonHash(i + vec2(1.0, 0.0)), f.x),
		mix(toonHash(i + vec2(0.0, 1.0)), toonHash(i + vec2(1.0, 1.0)), f.x),
		f.y
	);
}

// Painted lawn: soft light and dark patches, with a short tilted blade stroke in some cells.
vec4 toonMeadow(vec2 p) {
	float n = toonValue(p * 0.35) * 0.65 + toonValue(p * 1.1 + 13.0) * 0.35;
	float tone = 0.84 + 0.28 * smoothstep(0.32, 0.72, n);
	vec2 c = floor(p * 2.5);
	vec2 f = fract(p * 2.5) - 0.5;
	float h = toonHash(c);
	vec2 q = f - (vec2(toonHash(c + 3.1), toonHash(c + 7.7)) - 0.5) * 0.5;
	float lean = (h - 0.78) * 3.0;
	float tick = step(0.6, h) * toonLine(abs(q.x - q.y * lean), 0.035) * (1.0 - smoothstep(0.08, 0.2, abs(q.y)));
	return vec4(tone, tick, 1.0, 0.0);
}

vec4 toonStone(vec2 p) {
	vec2 i = floor(p);
	vec2 f = fract(p);
	float f1 = 8.0;
	float f2 = 8.0;
	vec2 best = vec2(0.0);
	for (int y = -1; y <= 1; y++) {
		for (int x = -1; x <= 1; x++) {
			vec2 g = vec2(float(x), float(y));
			vec2 o = vec2(toonHash(i + g), toonHash(i + g + 17.0));
			float d = length(g + 0.15 + o * 0.7 - f);
			if (d < f1) {
				f2 = f1;
				f1 = d;
				best = i + g;
			}
			else if (d < f2) {
				f2 = d;
			}
		}
	}
	return vec4(0.88 + 0.2 * toonHash(best), toonLine(f2 - f1, 0.07), smoothstep(0.0, 0.12, f2 - f1) * (0.8 + 0.2 * smoothstep(0.12, 0.5, f2 - f1)), 0.0);
}

vec4 toonAt(vec2 p, float scale) {
	#if TOON_PATTERN == 1
		return toonBrick(p, uBrickLength / scale);
	#elif TOON_PATTERN == 2
		return toonPlank(p);
	#elif TOON_PATTERN == 3
		return toonThatch(p);
	#elif TOON_PATTERN == 5
		return toonMeadow(p);
	#elif TOON_PATTERN == 6
		return toonDoor(p);
	#elif TOON_PATTERN == 7 || TOON_PATTERN == 8
		return toonBeam(p);
	#else
		return toonStone(p);
	#endif
}

// The pattern here, for the bump: its coordinates and scale, its height and how far its lines show, set as the color
// is drawn; and how its coordinates change per meter along the surface (view space), set as the normal is.
vec2 toonP = vec2(0.0);
float toonScale = 1.0;
float toonHeight = 1.0;
float toonFade = 0.0;
vec3 toonGradX = vec3(0.0);
vec3 toonGradY = vec3(0.0);
#ifdef TOON_BUMP
uniform float uBump;

// How much of a light toward l (view space) reaches here: less in what is sunk, and none where the pattern stands
// between, tested at two points toward the light along the height.
float toonShade(vec3 l, vec3 n) {
	if (toonFade < 0.01) {
		return 1.0;
	}
	float nl = max(dot(l, n), 0.0);
	vec3 t = l - n * dot(l, n);
	vec2 dir = vec2(dot(t, toonGradX), dot(t, toonGradY));
	// At an edge a quad's derivatives span two faces; a quarter course keeps that from reaching far.
	dir *= min(1.0, 0.25 / max(length(dir) * uBump * 4.0, 1e-6));
	// Two samples, written out: a loop round them reads as one of varying length inside the light loop.
	float s = uBump * 2.0;
	float above = max(
		(toonAt(toonP + dir * s, toonScale).z - toonHeight) * uBump - nl * s,
		(toonAt(toonP + dir * s * 2.0, toonScale).z - toonHeight) * uBump - nl * s * 2.0
	);
	float lit = 1.0 - clamp(above / (uBump * 0.25), 0.0, 1.0);
	return mix(1.0, mix(0.55, 1.0, toonHeight) * mix(0.45, 1.0, lit), toonFade);
}
#endif


// The pattern's coordinates here, in courses, and meters per course.
vec2 toonCourses(out float scale) {
	#if TOON_PATTERN == 6
		scale = uPatternScale;
		return vToonUv / scale;
	#else
	#ifdef TOON_LOCAL
		// The part's own frame, its faces told apart by the slope of its own position.
		vec3 n = normalize(cross(dFdx(vToonLocal), dFdy(vToonLocal)));
		vec3 w = vToonLocal;
	#else
		vec3 n = normalize(vToonNormal);
		vec3 w = vToonWorld;
	#endif
	vec3 an = abs(n);
	scale = an.y > 0.5 ? uPatternTopScale : uPatternScale;
	w /= scale;
	vec2 p;
	vec2 slope = n.xz;
	if (an.y > 0.5 && dot(slope, slope) > 0.0025) {
		// Slopes (roofs): courses run along the eaves, y rising uphill.
		slope = normalize(slope);
		p = vec2(dot(w.xz, vec2(-slope.y, slope.x)), -dot(w.xz, slope));
	}
	else if (an.y > 0.5) {
		p = vec2(dot(w.xz, vec2(uTopAxis.y, -uTopAxis.x)), dot(w.xz, uTopAxis));
	}
	else {
		p = an.x > an.z ? vec2(w.z, w.y) : vec2(w.x, w.y);
		#if TOON_PATTERN == 8
			p = p.yx;
		#endif
	}
	return p;
	#endif
}

vec3 toonPattern(vec3 diffuse) {
	float scale;
	vec2 p = toonCourses(scale);
	// Fade lines (and the bump) out where they would shimmer.
	float fade = 1.0 - smoothstep(0.25, 0.6, length(fwidth(p)));
	vec4 tl = toonAt(p, scale);
	float tone = tl.x;
	toonP = p;
	toonScale = scale;
	toonHeight = tl.z;
	toonFade = fade;
	// Warmth: toward amber, or toward the color's own gray.
	float warm = tl.w * fade;
	vec3 tinted = warm > 0.0
		? diffuse * mix(vec3(1.0), vec3(1.12, 1.0, 0.82), warm)
		: mix(diffuse, vec3(dot(diffuse, vec3(0.3, 0.59, 0.11))), -0.5 * warm);
	return tinted * mix(tone, 1.0, 1.0 - fade) * mix(1.0, 1.0 - uPatternInk, tl.y * fade);
}
#endif
`;

const TOON_COLOR = `
#if TOON_PATTERN > 0
	diffuseColor.rgb = toonPattern(diffuseColor.rgb);
	diffuseColor.rgb *= 1.0 - uSideDark * (1.0 - abs(normalize(vToonNormal).y));
#endif
`;

/** Bends the normal by the slope of the pattern's height, in view space, as three's bump map does from screen derivatives. */
const TOON_BUMP = `
#if defined(TOON_BUMP) && TOON_PATTERN > 0
{
	vec2 dh = vec2(dFdx(toonHeight), dFdy(toonHeight)) * uBump * toonFade;
	vec3 sx = dFdx(-vViewPosition);
	vec3 sy = dFdy(-vViewPosition);
	vec3 r1 = cross(sy, normal);
	vec3 r2 = cross(normal, sx);
	float det = dot(sx, r1) * faceDirection;
	// p per meter along the surface, for toonShade.
	float d = abs(dot(sx, r1)) < 1e-14 ? 1e14 : dot(sx, r1);
	toonGradX = (r1 * dFdx(toonP).x + r2 * dFdy(toonP).x) / d;
	toonGradY = (r1 * dFdx(toonP).y + r2 * dFdy(toonP).y) / d;
	normal = normalize(abs(det) * normal - sign(det) * (dh.x * r1 + dh.y * r2));
}
#endif
`;

/** Each direct light on a bumped pattern, shaded by {@link TOON_BUMP}'s height; the unlit side a little too. */
const TOON_SHADE = `
#if defined(TOON_BUMP) && TOON_PATTERN > 0
void RE_Direct_ToonShaded(const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in ToonMaterial material, inout ReflectedLight reflectedLight) {
	vec3 before = reflectedLight.directDiffuse;
	RE_Direct_Toon(directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
	vec3 added = reflectedLight.directDiffuse - before;
	// A light out of reach adds nothing, and is not tested.
	reflectedLight.directDiffuse = before + (dot(added, vec3(1.0)) > 0.0 ? added * toonShade(directLight.direction, geometryNormal) : added);
}
#undef RE_Direct
#define RE_Direct RE_Direct_ToonShaded
#endif
`;

const TOON_SHADE_AMBIENT = `
#if defined(TOON_BUMP) && TOON_PATTERN > 0
reflectedLight.indirectDiffuse *= mix(1.0, mix(0.8, 1.0, toonHeight), toonFade);
#endif
`;

const TOON_LIGHTS = `
reflectedLight.indirectDiffuse *= uToonShade;
{
	float toonRim = 1.0 - saturate(dot(normal, normalize(vViewPosition)));
	reflectedLight.indirectDiffuse += diffuseColor.rgb * uToonRim * smoothstep(0.6, 0.66, toonRim);
}
`;

/** Negative alpha tells the renderer's outline pass this surface opts out. Last write in the shader. */
const TOON_NO_OUTLINE = `
#ifdef TOON_NO_OUTLINE
	gl_FragColor.a = -1.0;
#endif
`;

/**
 * `MeshToonMaterial` with a hard-stepped ramp, tinted shadow side, rim light and drawn patterns.
 * Keeps Three's lights, shadows, maps and instancing, and fogs into the sky's haze ({@link hazeAt}); stacks with other
 * {@link patchShader} edits.
 */
export class ToonMaterial extends THREE.MeshToonMaterial {
	public readonly shade:THREE.Color;
	private _outline = true;
	private readonly _uniforms:{
		uToonShade:THREE.IUniform<THREE.Color>;
		uToonRim:THREE.IUniform<number>;
		uPatternScale:THREE.IUniform<number>;
		uPatternTopScale:THREE.IUniform<number>;
		uBrickLength:THREE.IUniform<number>;
		uTopAxis:THREE.IUniform<THREE.Vector2>;
		uPatternInk:THREE.IUniform<number>;
		uSideDark:THREE.IUniform<number>;
		uBump:THREE.IUniform<number>;
	};

	constructor(params:ToonMaterialParameters = {}) {
		const { bands, shade, rim, pattern, patternFrame, patternScale, topScale, brickLength, topAxis, patternInk, sideDark, bump, outline, ...base } = params;
		super({ gradientMap: toonRamp(bands), ...base });
		this.shade = new THREE.Color(shade ?? 0xffffff);
		this._uniforms = {
			uToonShade: { value: this.shade },
			uToonRim: { value: rim ?? 0 },
			uPatternScale: { value: patternScale ?? 0.25 },
			uPatternTopScale: { value: topScale ?? patternScale ?? 0.25 },
			uBrickLength: { value: brickLength ?? 2 * (patternScale ?? 0.25) },
			uTopAxis: { value: new THREE.Vector2(topAxis?.x ?? 0, topAxis?.z ?? 1).normalize() },
			uPatternInk: { value: patternInk ?? 0.45 },
			uSideDark: { value: sideDark ?? 0 },
			uBump: { value: 0 },
		};
		this.defines = {
			...this.defines,
			TOON_PATTERN: PATTERN_ID[pattern ?? 'none'],
			...patternFrame === 'part' ? { TOON_LOCAL: '' } : {},
		};
		this.outline = outline ?? true;
		this.bump = bump ?? BUMP_DEPTH[pattern ?? 'none'] * (patternScale ?? 0.25);
		const uniforms = this._uniforms;
		patchShader(this, 'toon', (shader) => {
			fogIntoHaze(shader);
			Object.assign(shader.uniforms, uniforms);
			shader.vertexShader = shader.vertexShader
				.replace('#include <common>', `#include <common>\n${TOON_COMMON_VERTEX}`)
				.replace('#include <project_vertex>', `#include <project_vertex>\n${TOON_VERTEX}`);
			shader.fragmentShader = shader.fragmentShader
				.replace('#include <common>', `#include <common>\n${TOON_COMMON_FRAGMENT}`)
				.replace('#include <color_fragment>', `#include <color_fragment>\n${TOON_COLOR}`)
				.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${TOON_BUMP}`)
				.replace('#include <lights_toon_pars_fragment>', `#include <lights_toon_pars_fragment>\n${TOON_SHADE}`)
				.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${TOON_SHADE_AMBIENT}\n${TOON_LIGHTS}`)
				.replace('#include <dithering_fragment>', `#include <dithering_fragment>\n${TOON_NO_OUTLINE}`);
		});
		patchCapsuleShadows(this);
	}

	/** Takes on `source`'s settings and its shader edits ({@link patchShader}), so a copy draws as it does. */
	public override copy(source:ToonMaterial):this {
		super.copy(source);
		this.defines = { ...source.defines };
		this.outline = source.outline;
		this.shade.copy(source.shade);
		this.rim = source.rim;
		this.patternScale = source.patternScale;
		this.topScale = source.topScale;
		this.brickLength = source.brickLength;
		this._uniforms.uTopAxis.value.copy(source._uniforms.uTopAxis.value);
		this.patternInk = source.patternInk;
		this.sideDark = source.sideDark;
		this.bump = source.bump;
		copyShaderPatches(source, this);
		return this;
	}

	/** Light levels from shadow to lit, as its ramp has them. */
	public get bands():number[] {
		return [...(this.gradientMap?.userData.bands as number[] | undefined) ?? DEFAULT_BANDS];
	}

	public get pattern():ToonPattern {
		const id = this.defines?.TOON_PATTERN as number | undefined;
		return (Object.keys(PATTERN_ID) as ToonPattern[]).find((p) => PATTERN_ID[p] === id) ?? 'none';
	}

	public get patternFrame():PatternFrame {
		return this.defines && 'TOON_LOCAL' in this.defines ? 'part' : 'world';
	}

	/** The way courses count along on flat tops, of length 1. */
	public get topAxis():XZ {
		const axis = this._uniforms.uTopAxis.value;
		return { x: axis.x, z: axis.y };
	}

	public get rim():number {
		return this._uniforms.uToonRim.value;
	}

	public set rim(value:number) {
		this._uniforms.uToonRim.value = value;
	}

	public get patternScale():number {
		return this._uniforms.uPatternScale.value;
	}

	public set patternScale(value:number) {
		this._uniforms.uPatternScale.value = value;
	}

	public get topScale():number {
		return this._uniforms.uPatternTopScale.value;
	}

	public set topScale(value:number) {
		this._uniforms.uPatternTopScale.value = value;
	}

	public get brickLength():number {
		return this._uniforms.uBrickLength.value;
	}

	public set brickLength(value:number) {
		this._uniforms.uBrickLength.value = value;
	}

	public get patternInk():number {
		return this._uniforms.uPatternInk.value;
	}

	public set patternInk(value:number) {
		this._uniforms.uPatternInk.value = value;
	}

	public get sideDark():number {
		return this._uniforms.uSideDark.value;
	}

	public set sideDark(value:number) {
		this._uniforms.uSideDark.value = value;
	}

	public get bump():number {
		return this._uniforms.uBump.value;
	}

	/** Its depth in meters; 0 lights the pattern flat and leaves the bump out of the shader. */
	public set bump(value:number) {
		this._uniforms.uBump.value = value;
		const defines = this.defines ??= {};
		if ('TOON_BUMP' in defines === value > 0) {
			return;
		}
		if (value > 0) {
			defines.TOON_BUMP = '';
		}
		else {
			delete defines.TOON_BUMP;
		}
		this.needsUpdate = true;
	}

	public get outline():boolean {
		return this._outline;
	}

	/**
	 * Off draws no ink for this surface's own edges; an inked surface in front of it still draws its
	 * full line over it. The ink pass reads alpha as its mask: opaque surfaces write alpha -1,
	 * transparent ones keep their alpha for blending and leave the mask beneath untouched ({@link underInk}).
	 * Set `transparent` first.
	 */
	public set outline(value:boolean) {
		this._outline = value;
		const defines = this.defines ??= {};
		if (!value && !this.transparent) {
			defines.TOON_NO_OUTLINE = '';
		}
		else {
			delete defines.TOON_NO_OUTLINE;
		}
		if (!value && this.transparent) {
			underInk(this);
		}
		else if (this.blending === THREE.CustomBlending) {
			this.blending = THREE.NormalBlending;
		}
		this.needsUpdate = true;
	}
}

import * as THREE from 'three';
import { patchShader } from './shader.js';

/**
 * The color of the haze a fogged surface fades into, by which way it lies from the eye: what shows behind it there, in
 * three stops blended smoothly. At and below the horizon the near `land` (a backdrop's hills), giving way up to
 * `landTop` (the sine of the elevation) to the far `mountains`, which give way from halfway up the land to
 * `mountainTop` to the sky, running from its `horizon` up to its `zenith` as the sky dome does. A fully fogged
 * house is then the color of whatever stands behind it. Over it all lies the glow of a sun of color `glow` (black for
 * none), round the way to the `sun` and along the horizon under a low one, as on the sky dome.
 */
export interface Haze {
	land:THREE.Color;
	landTop:number;
	mountains:THREE.Color;
	mountainTop:number;
	horizon:THREE.Color;
	zenith:THREE.Color;
	sun:THREE.Vector3;
	glow:THREE.Color;
}

/**
 * The sky's color `up` (the sine of the elevation) above the horizon: the horizon's in a pale band of haze low down,
 * deepening fast above it to the zenith's overhead.
 */
export function skyAt(horizon:THREE.Color, zenith:THREE.Color, up:number, out = new THREE.Color()):THREE.Color {
	return out.lerpColors(horizon, zenith, 1 - (1 - THREE.MathUtils.clamp(up, 0, 1)) ** 6);
}

/** The haze's color `up` (the sine of the elevation) from the eye, as every toon surface fogs into it, away from the sun's glow. */
export function hazeAt(haze:Haze, up:number, out = new THREE.Color()):THREE.Color {
	const toMountains = THREE.MathUtils.smoothstep(up, 0, haze.landTop);
	const toSky = THREE.MathUtils.smoothstep(up, haze.landTop / 2, haze.mountainTop);
	return out.lerpColors(haze.land, haze.mountains, toMountains).lerp(skyAt(haze.horizon, haze.zenith, up), toSky);
}

/** The haze every toon material fogs into, one for all (`Renderer.applyLook` sets it from the look); the sky dome reads the sky's part. */
export const HAZE_UNIFORMS = {
	uHazeLand: { value: new THREE.Color() },
	uHazeLandTop: { value: 0.0001 },
	uHazeMountains: { value: new THREE.Color() },
	uHazeMountainTop: { value: 0.0002 },
	uHazeHorizon: { value: new THREE.Color() },
	uHazeZenith: { value: new THREE.Color() },
	uHazeSun: { value: new THREE.Vector3(0, 1, 0) },
	uHazeGlow: { value: new THREE.Color() },
};

/** Sets the haze every toon material fogs into. */
export function setHaze(haze:Haze):void {
	HAZE_UNIFORMS.uHazeLand.value.copy(haze.land);
	// Each band at least a sliver tall, so the shader's smoothsteps never take an empty span.
	HAZE_UNIFORMS.uHazeLandTop.value = Math.max(haze.landTop, 0.0001);
	HAZE_UNIFORMS.uHazeMountains.value.copy(haze.mountains);
	HAZE_UNIFORMS.uHazeMountainTop.value = Math.max(haze.mountainTop, HAZE_UNIFORMS.uHazeLandTop.value / 2 + 0.0001);
	HAZE_UNIFORMS.uHazeHorizon.value.copy(haze.horizon);
	HAZE_UNIFORMS.uHazeZenith.value.copy(haze.zenith);
	HAZE_UNIFORMS.uHazeSun.value.copy(haze.sun).normalize();
	HAZE_UNIFORMS.uHazeGlow.value.copy(haze.glow);
}

/**
 * The sky's part of a shader, which the sky dome and the haze share so the fog meets the sky: {@link skyAt} as
 * `skyAt( up )`; `skyDaylight()`, how light the sky is, by its horizon, from 0.15 at night to 1 by day; and
 * `skyGlow( dir )`, the sun's glow the way `dir` (normalized) looks, as bright as the sky is light: a wide halo and a
 * tight one round the sun, and the horizon on its side lit up the lower it stands.
 */
export const SKY_COMMON = `
	uniform vec3 uHazeHorizon;
	uniform vec3 uHazeZenith;
	uniform vec3 uHazeSun;
	uniform vec3 uHazeGlow;
	vec3 skyAt( float up ) {
		float rise = 1.0 - clamp( up, 0.0, 1.0 );
		return mix( uHazeHorizon, uHazeZenith, 1.0 - pow( rise, 6.0 ) );
	}
	float skyDaylight() {
		return clamp( dot( uHazeHorizon, vec3( 0.2126, 0.7152, 0.0722 ) ) * 2.5, 0.15, 1.0 );
	}
	vec3 skyGlow( vec3 dir ) {
		float toward = max( dot( dir, uHazeSun ), 0.0 );
		float halo = 0.22 * pow( toward, 6.0 ) + 0.5 * pow( toward, 48.0 );
		vec2 across = dir.xz / max( length( dir.xz ), 1e-4 );
		vec2 sunAcross = uHazeSun.xz / max( length( uHazeSun.xz ), 1e-4 );
		float low = 1.0 - smoothstep( 0.0, 0.45, uHazeSun.y );
		float band = low * pow( max( dot( across, sunAcross ), 0.0 ), 3.0 ) * exp( -6.0 * max( dir.y, 0.0 ) );
		return uHazeGlow * skyDaylight() * ( halo + 0.45 * band );
	}
`;

/** The vertex shader's part: the way from the eye to the vertex, in the world's axes. */
const HAZE_VERTEX_COMMON = `
#ifdef USE_FOG
	varying vec3 vHazeDir;
#endif
`;

const HAZE_VERTEX = `
#ifdef USE_FOG
	vHazeDir = transpose( mat3( viewMatrix ) ) * mvPosition.xyz;
#endif
`;

/** The fragment shader's part: {@link hazeAt}, as the shader works it out, with the sun's glow over it. */
const HAZE_FRAGMENT_COMMON = `
#ifdef USE_FOG
	varying vec3 vHazeDir;
	uniform vec3 uHazeLand;
	uniform float uHazeLandTop;
	uniform vec3 uHazeMountains;
	uniform float uHazeMountainTop;
	${SKY_COMMON}
	vec3 hazeAt( vec3 dir ) {
		vec3 way = normalize( dir );
		float up = way.y;
		vec3 low = mix( uHazeLand, uHazeMountains, smoothstep( 0.0, uHazeLandTop, up ) );
		return mix( low, skyAt( up ), smoothstep( uHazeLandTop * 0.5, uHazeMountainTop, up ) ) + skyGlow( way );
	}
#endif
`;

/** Linear fog into the haze, where three would fog into one color. */
const HAZE_FOG = `
#if defined( USE_FOG ) && !defined( FOG_EXP2 )
	gl_FragColor.rgb = mix( gl_FragColor.rgb, hazeAt( vHazeDir ), smoothstep( fogNear, fogFar, vFogDepth ) );
#else
	#include <fog_fragment>
#endif
`;

/** Edits `shader` to fog into the haze (its {@link HAZE_UNIFORMS}), where three would fog into the fog's one color. */
export function fogIntoHaze(shader:THREE.WebGLProgramParametersWithUniforms):void {
	Object.assign(shader.uniforms, HAZE_UNIFORMS);
	shader.vertexShader = shader.vertexShader
		.replace('#include <common>', `#include <common>\n${HAZE_VERTEX_COMMON}`)
		.replace('#include <project_vertex>', `#include <project_vertex>\n${HAZE_VERTEX}`);
	shader.fragmentShader = shader.fragmentShader
		.replace('#include <common>', `#include <common>\n${HAZE_FRAGMENT_COMMON}`)
		.replace('#include <fog_fragment>', HAZE_FOG);
}

/**
 * Makes `material` fog into the haze as every toon material does, so a plain material far off fades into what shows
 * behind it rather than into the fog's one color.
 */
export function useHaze(material:THREE.Material):void {
	patchShader(material, 'haze', fogIntoHaze);
}

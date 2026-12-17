import * as THREE from 'three';

/**
 * The color of the haze a fogged surface fades into, by which way it lies from the eye: what shows behind it there, in
 * three stops blended smoothly. At and below the horizon the near `land` (a backdrop's hills), giving way up to
 * `landTop` (the sine of the elevation) to the far `mountains`, which give way from halfway up the land to
 * `mountainTop` to the sky, running from its `horizon` up to its `zenith` as the sky dome does. A fully fogged
 * house is then the color of whatever stands behind it.
 */
export interface Haze {
	land:THREE.Color;
	landTop:number;
	mountains:THREE.Color;
	mountainTop:number;
	horizon:THREE.Color;
	zenith:THREE.Color;
}

/** The sky's color `up` (the sine of the elevation) above the horizon: the horizon's holds low, as haze does, and gives way overhead. */
export function skyAt(horizon:THREE.Color, zenith:THREE.Color, up:number, out = new THREE.Color()):THREE.Color {
	return out.lerpColors(horizon, zenith, Math.sqrt(Math.max(0, up)));
}

/** The haze's color `up` (the sine of the elevation) from the eye, as every toon surface fogs into it. */
export function hazeAt(haze:Haze, up:number, out = new THREE.Color()):THREE.Color {
	const toMountains = THREE.MathUtils.smoothstep(up, 0, haze.landTop);
	const toSky = THREE.MathUtils.smoothstep(up, haze.landTop / 2, haze.mountainTop);
	return out.lerpColors(haze.land, haze.mountains, toMountains).lerp(skyAt(haze.horizon, haze.zenith, up), toSky);
}

/** The haze every toon material fogs into, one for all (`Renderer.applyLook` sets it from the look). */
export const HAZE_UNIFORMS = {
	uHazeLand: { value: new THREE.Color() },
	uHazeLandTop: { value: 0.0001 },
	uHazeMountains: { value: new THREE.Color() },
	uHazeMountainTop: { value: 0.0002 },
	uHazeHorizon: { value: new THREE.Color() },
	uHazeZenith: { value: new THREE.Color() },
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
}

/** The vertex shader's part: the way from the eye to the vertex, in the world's axes. */
export const HAZE_VERTEX_COMMON = `
#ifdef USE_FOG
	varying vec3 vHazeDir;
#endif
`;

export const HAZE_VERTEX = `
#ifdef USE_FOG
	vHazeDir = transpose( mat3( viewMatrix ) ) * mvPosition.xyz;
#endif
`;

/** The fragment shader's part: {@link hazeAt}, as the shader works it out. */
export const HAZE_FRAGMENT_COMMON = `
#ifdef USE_FOG
	varying vec3 vHazeDir;
	uniform vec3 uHazeLand;
	uniform float uHazeLandTop;
	uniform vec3 uHazeMountains;
	uniform float uHazeMountainTop;
	uniform vec3 uHazeHorizon;
	uniform vec3 uHazeZenith;
	vec3 hazeAt( vec3 dir ) {
		float up = normalize( dir ).y;
		vec3 sky = mix( uHazeHorizon, uHazeZenith, sqrt( max( up, 0.0 ) ) );
		vec3 low = mix( uHazeLand, uHazeMountains, smoothstep( 0.0, uHazeLandTop, up ) );
		return mix( low, sky, smoothstep( uHazeLandTop * 0.5, uHazeMountainTop, up ) );
	}
#endif
`;

/** Linear fog into the haze, where three would fog into one color. */
export const HAZE_FOG = `
#if defined( USE_FOG ) && !defined( FOG_EXP2 )
	gl_FragColor.rgb = mix( gl_FragColor.rgb, hazeAt( vHazeDir ), smoothstep( fogNear, fogFar, vFogDepth ) );
#else
	#include <fog_fragment>
#endif
`;

import * as THREE from 'three';
import { HAZE_UNIFORMS, SKY_COMMON } from './haze.js';

/** How much of the sky clouds cover where a look's sky does not say. */
const CLOUDS = 0.3;
/** How fast the clouds drift, in their layer's own lengths a second. */
const DRIFT = 0.004;

const VERTEX = `
varying vec3 vDir;
void main() {
	vDir = position;
	vec4 at = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
	// On the far plane: behind everything.
	gl_Position = at.xyww;
}
`;

const FRAGMENT = `
uniform float uClouds;
uniform vec3 uGround;
uniform float uDrift;
varying vec3 vDir;
${SKY_COMMON}
float hash( vec2 p ) {
	p = fract( p * vec2( 123.34, 456.21 ) );
	p += dot( p, p + 45.32 );
	return fract( p.x * p.y );
}
float noise( vec2 p ) {
	vec2 i = floor( p );
	vec2 f = fract( p );
	vec2 u = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( hash( i ), hash( i + vec2( 1.0, 0.0 ) ), u.x ), mix( hash( i + vec2( 0.0, 1.0 ) ), hash( i + vec2( 1.0, 1.0 ) ), u.x ), u.y );
}
float density( vec2 p ) {
	float sum = 0.0;
	float part = 0.5;
	for ( int i = 0; i < 4; i++ ) {
		sum += part * noise( p );
		p = p * 2.07 + vec2( 3.1, 1.7 );
		part *= 0.5;
	}
	return sum;
}
void main() {
	vec3 dir = normalize( vDir );
	// Below the horizon, the ground past the world's edge, met at the horizon by its haze.
	vec3 color = mix( skyAt( dir.y ), uGround, smoothstep( 0.0, 0.04, -dir.y ) ) + skyGlow( dir );
	// The sun's disc, as wide as the moon a night hangs there.
	color += 2.0 * uHazeGlow * smoothstep( 0.99955, 0.9997, dot( dir, uHazeSun ) );
	if ( uClouds > 0.0 && dir.y > 0.0 ) {
		// A flat layer overhead, seen in perspective, thinning out toward the horizon.
		vec2 at = dir.xz / ( dir.y + 0.1 ) * 1.4 + vec2( uDrift, uDrift * 0.4 );
		float dense = density( at );
		float edge = mix( 0.72, 0.4, uClouds );
		float cover = smoothstep( edge, edge + 0.04, dense ) * smoothstep( 0.0, 0.08, dir.y );
		// Two tones: lit, and shaded where the cloud is denser toward the sun.
		float shaded = step( dense + 0.03, density( at + uHazeSun.xz * 0.2 ) );
		float daylight = skyDaylight();
		vec3 lit = mix( uHazeHorizon, vec3( 1.15 ), 0.85 * daylight ) + 0.6 * skyGlow( dir );
		vec3 shade = mix( uHazeZenith, uHazeHorizon, 0.5 ) * mix( 0.55, 0.9, daylight );
		color = mix( color, mix( lit, shade, shaded ), cover );
	}
	gl_FragColor = vec4( color, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

/**
 * The sky behind everything, drawn as the look's `sky` says: from its horizon up to its zenith, the sun's disc and glow
 * as the haze has them, and soft clouds drifting over it. It stands where the camera does, is drawn before the
 * backdrop, and neither tests nor writes depth. It is no part of the world: a walk over the scene's meshes passes it by.
 */
export class SkyDome extends THREE.Group {
	private readonly _material:THREE.ShaderMaterial;
	private readonly _mesh:THREE.Mesh;

	constructor() {
		super();
		this.name = 'Sky';
		this.renderOrder = -2;
		this.visible = false;
		this._material = new THREE.ShaderMaterial({
			vertexShader: VERTEX,
			fragmentShader: FRAGMENT,
			uniforms: {
				uHazeHorizon: HAZE_UNIFORMS.uHazeHorizon,
				uHazeZenith: HAZE_UNIFORMS.uHazeZenith,
				uHazeSun: HAZE_UNIFORMS.uHazeSun,
				uHazeGlow: HAZE_UNIFORMS.uHazeGlow,
				uClouds: { value: CLOUDS },
				uGround: { value: new THREE.Color() },
				uDrift: { value: 0 },
			},
			side: THREE.BackSide,
			depthTest: false,
			depthWrite: false,
			fog: false,
		});
		this._mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this._material);
		this._mesh.frustumCulled = false;
		this.add(this._mesh);
	}

	/**
	 * Shown for a look with a `sky`, its clouds as it says and its ground below the horizon its near land's color (its
	 * horizon's where it names no land); hidden for one without. Its colors and sun are the haze's.
	 */
	public paint(sky:{ horizon:number; clouds?:number; land?:{ color:number } } | undefined):void {
		this.visible = sky !== undefined;
		this._material.uniforms.uClouds!.value = sky?.clouds ?? CLOUDS;
		(this._material.uniforms.uGround!.value as THREE.Color).setHex(sky ? sky.land?.color ?? sky.horizon : 0x000000);
	}

	/** Where `eye` stands, its clouds drifted on to `seconds`. */
	public place(eye:THREE.Camera, seconds:number):void {
		eye.getWorldPosition(this.position);
		this.updateMatrixWorld(true);
		this._material.uniforms.uDrift!.value = seconds * DRIFT;
	}

	public dispose():void {
		this._mesh.geometry.dispose();
		this._material.dispose();
	}
}

import * as THREE from 'three';
import { Component } from '@arc-director/kindling';
import { Weather } from '../director/weather';
import { Order } from '../engine/order';

/** Flakes in the air around the camera, how far out they reach either way and how high, and how fast they fall. */
const FLAKES = 4000;
const REACH = 24;
const HEIGHT = 18;
const FALL = 1.4;
/** How far a flake sways side to side, and how fast. */
const SWAY = 0.35;
const SWAY_RATE = 0.9;
const FLAKE_SIZE = 0.09;

/** Where the camera is this frame. */
const eye = new THREE.Vector3();

/** `value` brought into the span `around - half` to `around + half`, wrapping round. */
function wrap(value:number, around:number, half:number):number {
	const span = half * 2;
	return around - half + ((((value - around + half) % span) + span) % span);
}

/** A soft white dot, a flake's picture. */
function flakePicture():THREE.Texture {
	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = 32;
	const g = canvas.getContext('2d')!;
	const fade = g.createRadialGradient(16, 16, 0, 16, 16, 16);
	fade.addColorStop(0, 'rgba(255,255,255,1)');
	fade.addColorStop(0.5, 'rgba(255,255,255,0.8)');
	fade.addColorStop(1, 'rgba(255,255,255,0)');
	g.fillStyle = fade;
	g.fillRect(0, 0, 32, 32);
	return new THREE.CanvasTexture(canvas);
}

/**
 * Snow falling wherever the camera looks while the world's weather is `snow`: flakes in a box about the camera, each
 * swaying as it falls and coming round to the top once it passes the bottom, so the air is never empty.
 */
export class Snowfall extends Component {
	public static override order = Order.present;
	private _flakes:THREE.Points | undefined;
	/** Each flake's own phase, so they sway apart. */
	private _phases:Float32Array | undefined;

	public override lateUpdate(dt:number):void {
		const world = this.gameObject.world;
		const camera = world?.renderer?.findCamera()?.native;
		if (!world || !camera) {
			return;
		}
		const isSnowing = world.weather === Weather.Snow;
		if (this._flakes) {
			this._flakes.visible = isSnowing;
		}
		if (!isSnowing) {
			return;
		}
		const flakes = this._flakes ?? this.makeFlakes(world.native);
		camera.getWorldPosition(eye);
		const at = flakes.geometry.getAttribute('position') as THREE.BufferAttribute;
		const xyz = at.array as Float32Array;
		const phases = this._phases!;
		const t = world.time;
		for (let i = 0; i < FLAKES; i++) {
			const sway = Math.cos(t * SWAY_RATE + phases[i]!) * SWAY * dt;
			xyz[i * 3] = wrap(xyz[i * 3]! + sway, eye.x, REACH);
			xyz[i * 3 + 1] = wrap(xyz[i * 3 + 1]! - FALL * dt, eye.y, HEIGHT / 2);
			xyz[i * 3 + 2] = wrap(xyz[i * 3 + 2]! + sway * 0.6, eye.z, REACH);
		}
		at.needsUpdate = true;
	}

	public override onDestroy():void {
		if (!this._flakes) {
			return;
		}
		this._flakes.removeFromParent();
		this._flakes.geometry.dispose();
		const material = this._flakes.material as THREE.PointsMaterial;
		material.map?.dispose();
		material.dispose();
	}

	/** The flakes, strewn through the box about the origin (the first frame wraps them round the camera), in `scene`. */
	private makeFlakes(scene:THREE.Object3D):THREE.Points {
		const xyz = new Float32Array(FLAKES * 3);
		const phases = new Float32Array(FLAKES);
		// Strewn by golden-ratio steps: evenly, and the same every time.
		for (let i = 0; i < FLAKES; i++) {
			xyz[i * 3] = ((i * 0.6180339) % 1) * REACH * 2;
			xyz[i * 3 + 1] = ((i * 0.7548776) % 1) * HEIGHT;
			xyz[i * 3 + 2] = ((i * 0.5698403) % 1) * REACH * 2;
			phases[i] = (i * 2.3999632) % (Math.PI * 2);
		}
		const geometry = new THREE.BufferGeometry();
		geometry.setAttribute('position', new THREE.BufferAttribute(xyz, 3));
		const material = new THREE.PointsMaterial({ color: 0xffffff, size: FLAKE_SIZE, map: flakePicture(), transparent: true, depthWrite: false, sizeAttenuation: true });
		const flakes = new THREE.Points(geometry, material);
		// They move every frame, so their bounds never hold: drawn always.
		flakes.frustumCulled = false;
		scene.add(flakes);
		this._flakes = flakes;
		this._phases = phases;
		return flakes;
	}
}

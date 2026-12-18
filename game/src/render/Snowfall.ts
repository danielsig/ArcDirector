import * as THREE from 'three';
import { Component, type World } from '@arc-director/kindling';
import { seeded } from 'arc-director';
import { Weather } from '../director/weather';
import { Order } from '../engine/order';
import { Interior } from '../kit/houses/interior';

/** Flakes in the air around the camera, how far out they reach either way and how high, and how fast they fall. */
const FLAKES = 4000;
const REACH = 24;
const HEIGHT = 18;
const FALL = 1.4;
/** How far a flake's own fall speed strays from `FALL`, either way, as a share of it. */
const FALL_SPREAD = 0.35;
/** How far a flake sways side to side, and how fast. */
const SWAY = 0.35;
const SWAY_RATE = 0.9;
const FLAKE_SIZE = 0.09;
/** Where a flake under a roof is drawn: far below everything, so it shows nowhere. */
const HIDDEN = -1e5;
/** How far over a house's ceiling a flake still counts as under its roof (m): its roof's height at most. */
const ROOF_RISE = 5;

/** A 1 m cell's key, from its whole x and z. */
const cellKey = (x:number, z:number):number => Math.floor(x) * 65536 + Math.floor(z);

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
 * swaying as it falls and coming round to the top once it passes the bottom, so the air is never empty. No flake shows
 * under a house's roof: it falls on through, unseen, and shows again once out from under it.
 */
export class Snowfall extends Component {
	public static override order = Order.present;
	private _flakes:THREE.Points | undefined;
	/** Each flake's own phase, so they sway apart. */
	private _phases:Float32Array | undefined;
	/** Each flake's own fall speed, so they drift apart as they fall. */
	private _speeds:Float32Array | undefined;
	/** Where each flake is as it falls, drawn there unless a roof is over it. */
	private _falling:Float32Array | undefined;
	/** The top of the roofed air over each 1 m cell inside a house, as of the world's `structure` it was found at. */
	private _roofed = { structure: -1, tops: new Map<number, number>() };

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
		const falling = this._falling!;
		const phases = this._phases!;
		const speeds = this._speeds!;
		const tops = this.roofedTops(world);
		const t = world.time;
		for (let i = 0; i < FLAKES; i++) {
			const sway = Math.cos(t * SWAY_RATE + phases[i]!) * SWAY * dt;
			const x = falling[i * 3] = wrap(falling[i * 3]! + sway, eye.x, REACH);
			const y = falling[i * 3 + 1] = wrap(falling[i * 3 + 1]! - speeds[i]! * dt, eye.y, HEIGHT / 2);
			const z = falling[i * 3 + 2] = wrap(falling[i * 3 + 2]! + sway * 0.6, eye.z, REACH);
			const top = tops.get(cellKey(x, z));
			xyz[i * 3] = x;
			xyz[i * 3 + 1] = top !== undefined && y < top ? HIDDEN : y;
			xyz[i * 3 + 2] = z;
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

	/** The top of the roofed air over each 1 m cell inside a house's wings: found again only when the world's objects change. */
	private roofedTops(world:World):Map<number, number> {
		const roofed = this._roofed;
		if (roofed.structure === world.structure) {
			return roofed.tops;
		}
		roofed.structure = world.structure;
		roofed.tops.clear();
		world.forEachComponent(Interior, (house, go) => {
			if (house.room) {
				return;
			}
			const top = go.transform.position.y + house.ceiling + ROOF_RISE;
			for (const { minX, maxX, minZ, maxZ } of house.wings.length > 0 ? house.wings : [house.bounds]) {
				for (let x = Math.floor(minX); x < maxX; x++) {
					for (let z = Math.floor(minZ); z < maxZ; z++) {
						roofed.tops.set(cellKey(x, z), top);
					}
				}
			}
		});
		return roofed.tops;
	}

	/** The flakes, strewn through the box about the origin (the first frame wraps them round the camera), in `scene`. */
	private makeFlakes(scene:THREE.Object3D):THREE.Points {
		const xyz = new Float32Array(FLAKES * 3);
		const phases = new Float32Array(FLAKES);
		const speeds = new Float32Array(FLAKES);
		// Strewn at random, the same every time, so no rows or lattice show.
		const chance = seeded(FLAKES);
		for (let i = 0; i < FLAKES; i++) {
			xyz[i * 3] = chance() * REACH * 2;
			xyz[i * 3 + 1] = chance() * HEIGHT;
			xyz[i * 3 + 2] = chance() * REACH * 2;
			phases[i] = chance() * Math.PI * 2;
			speeds[i] = FALL * (1 + (chance() * 2 - 1) * FALL_SPREAD);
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
		this._speeds = speeds;
		this._falling = xyz.slice();
		return flakes;
	}
}

import * as THREE from 'three';
import { Component } from '@arc-director/kindling';
import { darknessAt, farTint, hourAt, lookAt, withFar, type DayCycle } from './day-cycle';

/**
 * How often the sky's colors move on, in seconds of play. The sun itself moves once an hour of the day: its shadows
 * are drawn again each time it moves, so it moves seldom.
 */
const LOOK_EVERY = 1;
/**
 * Where the moon hangs in the backdrop: this share of the way out to the backdrop's farthest scenery (so hanging it there
 * never shrinks the rest, which the renderer fits within the camera's `far`), and how wide it looks, as a share of how far
 * off it is. With nothing else in the backdrop it hangs `alone` m off.
 */
const MOON = { within: 0.9, size: 0.03, alone: 100 } as const;
/** The way a circle faces. */
const FACING = new THREE.Vector3(0, 0, 1);
/** How dark it is when the moon shows. */
const MOON_RISES = 0.5;

/**
 * A scene's time of day, worked out from how long it has been played (`world.time`): its look moves through its
 * `cycle`'s looks, the backdrop takes the hour's light, the sun goes round with the hours, the full moon shines at night,
 * and `world.darkness` says how dark it is, for the lamps.
 */
export class SkyClock extends Component {
	public cycle:DayCycle | undefined;
	private _shownAt = -Infinity;
	private _moon:THREE.Mesh | undefined;

	public override update():void {
		const world = this.gameObject.world;
		const cycle = this.cycle;
		if (!world || !cycle) {
			return;
		}
		const now = world.time;
		// Again at once when the clock was set back (a save loaded).
		if (now - this._shownAt < LOOK_EVERY && now >= this._shownAt) {
			return;
		}
		this._shownAt = now;
		const hour = hourAt(cycle, now);
		const look = withFar(cycle, lookAt(cycle, hour, Math.floor(hour)));
		world.darkness = darknessAt(cycle, hour);
		world.renderer?.applyLook(look);
		this.showMoon(world.darkness >= MOON_RISES ? look.sun?.from : undefined);
		this.tintBackdrop(farTint(look, lookAt(cycle, cycle.startHour)));
	}

	public override onDestroy():void {
		this._moon?.removeFromParent();
		this._moon?.geometry.dispose();
		(this._moon?.material as THREE.Material | undefined)?.dispose();
	}

	/** The backdrop's scenery but the moon, colored for the look the scene starts in, lit as the hour's look lights the land. */
	private tintBackdrop(tint:number):void {
		this.gameObject.world?.renderer?.backdrop.traverse((node) => {
			const material = (node as THREE.Mesh).material;
			if (node !== this._moon && material instanceof THREE.MeshBasicMaterial) {
				material.color.setHex(tint);
			}
		});
	}

	/** The full moon in the backdrop, the way `from` says; none without one. */
	private showMoon(from:{ x:number; y:number; z:number } | undefined):void {
		const backdrop = this.gameObject.world?.renderer?.backdrop;
		if (!backdrop) {
			return;
		}
		if (!this._moon) {
			this._moon = new THREE.Mesh(new THREE.CircleGeometry(1, 24), new THREE.MeshBasicMaterial({ color: 0xf2f4ff, fog: false, toneMapped: false }));
			this._moon.name = 'moon';
		}
		hangMoon(backdrop, this._moon, from);
	}
}

/**
 * `moon` hung in `backdrop` the way `from` says, within the backdrop's farthest scenery so the backdrop is fitted to the
 * camera as it was; hidden without a way.
 */
export function hangMoon(backdrop:THREE.Object3D, moon:THREE.Object3D, from:{ x:number; y:number; z:number } | undefined):void {
	if (moon.parent !== backdrop) {
		backdrop.add(moon);
	}
	// Behind all the backdrop's scenery, which is painted in its draw order.
	moon.renderOrder = Math.min(0, ...backdrop.children.filter((child) => child !== moon).map((child) => child.renderOrder)) - 1;
	moon.visible = !!from;
	if (!from) {
		return;
	}
	const far = (backdropReach(backdrop, moon) || MOON.alone) * MOON.within;
	moon.scale.setScalar(far * MOON.size);
	moon.position.set(from.x, from.y, from.z).normalize().multiplyScalar(far);
	// Its face turned back to the camera, at the backdrop's middle.
	moon.quaternion.setFromUnitVectors(FACING, moon.position.clone().normalize().negate());
}

const sphere = new THREE.Sphere();
const toBackdrop = new THREE.Matrix4();

/** How far from its middle the farthest of `backdrop`'s meshes but `except` reaches, in the backdrop's own meters: 0 with none. */
export function backdropReach(backdrop:THREE.Object3D, except?:THREE.Object3D):number {
	backdrop.updateMatrixWorld(true);
	toBackdrop.copy(backdrop.matrixWorld).invert();
	let reach = 0;
	backdrop.traverse((node) => {
		const { geometry } = node as THREE.Mesh;
		if (!geometry || node === except) {
			return;
		}
		if (!geometry.boundingSphere) {
			geometry.computeBoundingSphere();
		}
		sphere.copy(geometry.boundingSphere!).applyMatrix4(node.matrixWorld).applyMatrix4(toBackdrop);
		reach = Math.max(reach, sphere.center.length() + sphere.radius);
	});
	return reach;
}

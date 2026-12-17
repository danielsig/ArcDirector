import * as THREE from 'three';
import { Component } from '../core/Component.js';

/** An impact frame being shown: where the blow struck (world, a body's middle) and whether this frame is the inverted one. */
export type ImpactFrame = { at:THREE.Vector3; invert:boolean };

/**
 * The view. Besides its lens it carries what hits do to the view, all in game time: a {@link shake},
 * a {@link punch} in, and the black-and-white {@link impact} frame, which the `Renderer` draws.
 */
export class Camera extends Component {
	public fov = 50;
	public near = 0.1;
	/** How far it draws (m): nothing past it is drawn, and the `Renderer`'s backdrop shrinks toward it to stay within. */
	public far = 120;
	/**
	 * Width over height of a picture the view is framed as, if any: on a wider canvas the lens narrows, so the view crops
	 * top and bottom as that picture covering the canvas would; on a narrower one its height crops the sides alike.
	 */
	public coverAspect:number | undefined;
	public readonly native = new THREE.PerspectiveCamera(50, 1, 0.1, 120);

	private _shake = { amount: 0, t0: 0, seconds: 0, seed: 0 };
	private _punch = { amount: 0, t0: 0, seconds: 0 };
	private _impact = { at: new THREE.Vector3(), t0: 0, seconds: 0 };

	public override awake():void {
		this.native.name = 'Camera';
		this.syncNative();
		this.gameObject.transform.object3D.add(this.native);
	}

	/** Shakes the view up to `amount` m, dying away over `seconds`. A weaker shake does not cut a stronger one short. */
	public shake(amount:number, seconds:number):void {
		if (amount >= this.shakeAmount()) {
			this._shake = { amount, t0: this.gameObject.world!.time, seconds, seed: Math.random() * 100 };
		}
	}

	/** Kicks the view `amount` m toward where it looks, springing back over `seconds`. */
	public punch(amount:number, seconds:number):void {
		this._punch = { amount, t0: this.gameObject.world!.time, seconds };
	}

	/**
	 * Shows an impact frame for `seconds`: the view drops to black and white, whatever stands near
	 * `at` (world, the middle of the body struck) a white silhouette on black, with speed lines
	 * bursting out from it, inverting halfway through.
	 */
	public impact(at:THREE.Vector3, seconds:number):void {
		this._impact = { at: at.clone(), t0: this.gameObject.world!.time, seconds };
	}

	/**
	 * Meters along the ground from the camera, whichever way it turns, within which it can show anything: out to the
	 * scene's fog, where everything has faded (else `far`), at the corners of the view, which reach farthest.
	 */
	public get sight():number {
		const fog = this.gameObject.world?.native.fog;
		const depth = Math.min(this.far, fog instanceof THREE.Fog ? fog.far : Infinity);
		const tan = Math.tan(this.fov * Math.PI / 360);
		return depth * Math.hypot(1, tan, tan * this.native.aspect);
	}

	/** The impact frame to draw now, or null. */
	public get impactFrame():ImpactFrame | undefined {
		const { at, t0, seconds } = this._impact;
		const t = this.gameObject.world!.time - t0;
		return t >= 0 && t < seconds ? { at, invert: t >= seconds / 2 } : undefined;
	}

	public override update(dt:number):void {
		this.syncNative();
		const shake = this.shakeAmount();
		const { seed } = this._shake;
		const t = this.gameObject.world!.time;
		this.native.position.set(
			shake * (Math.sin(t * 61 + seed) + 0.5 * Math.sin(t * 97 + seed * 2)) / 1.5,
			shake * (Math.sin(t * 53 + seed * 3) + 0.5 * Math.sin(t * 89 + seed * 5)) / 1.5,
			0,
		);
		const punch = this._punch;
		const u = punch.seconds > 0 ? (t - punch.t0) / punch.seconds : 1;
		if (u >= 0 && u < 1) {
			// In fast, back slowly.
			this.native.position.z = -punch.amount * (u < 0.15 ? u / 0.15 : (1 - (u - 0.15) / 0.85) ** 2);
		}
	}

	public override onDestroy():void {
		this.native.removeFromParent();
	}

	/** How far the shake moves the view now (m). */
	private shakeAmount():number {
		const { amount, t0, seconds } = this._shake;
		const u = seconds > 0 ? (this.gameObject.world!.time - t0) / seconds : 1;
		return u >= 0 && u < 1 ? amount * (1 - u) ** 2 : 0;
	}

	private syncNative():void {
		const aspect = this.native.aspect;
		const cover = this.coverAspect;
		this.native.fov = cover && aspect > cover ? Math.atan(Math.tan(this.fov * Math.PI / 360) * cover / aspect) * 360 / Math.PI : this.fov;
		this.native.near = this.near;
		this.native.far = this.far;
		this.native.updateProjectionMatrix();
	}
}

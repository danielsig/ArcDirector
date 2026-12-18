import { clamp, yawToForward } from '../core/math.js';
import type { Vec3 } from '../core/Transform.js';
import { Camera } from './Camera.js';
import { CameraRig } from './CameraRig.js';

/**
 * A view close behind its target and to one side, looking past its shoulder. The pointer tilts it, the wheel or a
 * pinch moves it nearer or farther, and it comes closer rather than let anything stand between it and its target.
 */
export class ShoulderCamera extends CameraRig {
	public override pitch = 0.21;
	public minPitch = -0.35;
	public maxPitch = 1.05;
	public override distance = 3.4;
	public override minDistance = 1.4;
	public override maxDistance = 7;
	/** Meters it stands to its target's right; negative is left. */
	public shoulder = 0.55;
	/** How high above its target's feet the point is that it turns about and looks past. */
	public pivotHeight = 1.5;
	/** Meters it keeps from whatever stands between that point and itself (`World.linecast`). */
	public clearance = 0.2;
	/** Seconds it takes to reach a new target. */
	public glide = 0.5;
	/** Degrees the view takes in, top to bottom: the lens it gives the `Camera` beside it as it starts. */
	public fov = 58;
	/** Radians it tilts for each pixel the pointer moves up or down. */
	public tiltSens = 0.0024;
	/** Meters it moves nearer or farther for each pixel the wheel turns. */
	public wheelSens = 0.004;
	/** How quickly `yaw` eases toward `orbitYaw`: the part of the way left it closes is `1 - e^(-easeBehind * dt)`. */
	public easeBehind = 12;

	/** The point it turned about last frame, and where a glide to a new target starts from. */
	private _pivot:Vec3 | undefined;
	private _glideFrom:Vec3 | undefined;
	/** Seconds of the glide left. */
	private _gliding = 0;

	public override start():void {
		const lens = this.gameObject.getComponent(Camera);
		if (lens) {
			lens.fov = this.fov;
		}
	}

	public override lateUpdate(dt:number):void {
		const input = this.gameObject.world?.input;
		if (!input) {
			return;
		}
		this.pitch = clamp(this.pitch + input.lookDeltaY * this.tiltSens, this.minPitch, this.maxPitch);
		this.distance = clamp((this.distance + input.wheelDelta * this.wheelSens) / input.pinch, this.minDistance, this.maxDistance);
		// The look turns as far as the pointer did, never the short way round: a fast whole turn is a whole turn.
		this.yaw += (this.orbitYaw - this.yaw) * (1 - Math.exp(-this.easeBehind * dt));
		this._gliding = Math.max(0, this._gliding - dt);
		this.place();
	}

	/** Follows `targetID` from now on: it glides there and turns to look along `yaw`. */
	public override follow(targetID:string, yaw:number):void {
		super.follow(targetID, yaw);
		this._glideFrom = this._pivot && { ...this._pivot };
		this._gliding = this._glideFrom ? this.glide : 0;
	}

	public override snap():void {
		this.yaw = this.orbitYaw;
		this._gliding = 0;
		this.place();
	}

	private place():void {
		const world = this.gameObject.world;
		const target = world?.findByID(this.targetID);
		if (!world || !target) {
			return;
		}
		const pivot = this.pivotAt(target.transform.position);
		this._pivot = pivot;
		const fwd = yawToForward(this.yaw);
		const level = Math.cos(this.pitch) * this.distance;
		const want = {
			x: pivot.x - fwd.x * level - fwd.z * this.shoulder,
			y: pivot.y + Math.sin(this.pitch) * this.distance,
			z: pivot.z - fwd.z * level + fwd.x * this.shoulder,
		};
		const kept = this.getClearPart(pivot, want);
		const at = this.gameObject.transform.position;
		at.x = pivot.x + (want.x - pivot.x) * kept;
		at.y = pivot.y + (want.y - pivot.y) * kept;
		at.z = pivot.z + (want.z - pivot.z) * kept;
		this.gameObject.transform.yaw = this.yaw;
		this.gameObject.transform.pitch = -this.pitch;
	}

	/**
	 * How far along the line from `pivot` to `want` it may stand, 0 at `pivot` to 1 at `want`: short of the first thing
	 * on it by `clearance`. A host that keeps it inside spaces of its own (a room under its ceiling) takes the least of
	 * this and theirs.
	 */
	protected getClearPart(pivot:Vec3, want:Vec3):number {
		const hit = this.gameObject.world?.linecast(pivot, want);
		const reach = Math.hypot(want.x - pivot.x, want.y - pivot.y, want.z - pivot.z);
		return hit ? Math.max(0, hit.t * reach - this.clearance) / Math.max(reach, 1e-6) : 1;
	}

	/** The point it turns about: `pivotHeight` over `feet`, or on the way there from the last target while it glides. */
	private pivotAt(feet:Vec3):Vec3 {
		const goal = { x: feet.x, y: feet.y + this.pivotHeight, z: feet.z };
		const from = this._glideFrom;
		if (!from || this._gliding <= 0 || this.glide <= 0) {
			return goal;
		}
		const left = this._gliding / this.glide;
		const ease = left * left * (3 - 2 * left);
		return {
			x: goal.x + (from.x - goal.x) * ease,
			y: goal.y + (from.y - goal.y) * ease,
			z: goal.z + (from.z - goal.z) * ease,
		};
	}
}

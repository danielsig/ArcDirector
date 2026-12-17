import { MeshRenderer } from '@arc-director/kindling';
import { Vitals } from '../engine/components';
import { Order } from '../engine/order';
import { BodyAnimation } from './BodyAnimation';
import { BITE_HIT, GAITS, applyPose, bitePose, blendPose, fallPose, gaitFor, movePose, skeletonOf, standPose, type Gait, type WolfPose, type WolfSkeleton } from './wolf-pose';

/** Under this speed (m/s) a wolf stands. */
const MOVING = 0.15;
/** How fast the speed it is shown at follows how fast it goes (per second). */
const SPEED_FOLLOW = 8;
/** A move farther than this (m) in one frame is a jump to somewhere else, not a step. */
const JUMP = 2;
/** Seconds one pose takes to fade into the next. */
const FADE = 0.2;
/** Seconds it takes to fall. */
const FALL_SECONDS = 0.7;

/**
 * Poses a wolf (`Wolf` model, rigged by `build-models.mjs` `quadruped`) from what its body does: standing, walking,
 * trotting or galloping at the pace it moves (each foot planted while on the ground, its beat set by the distance
 * gone, and stepping round as it turns on the spot), biting when it strikes, and falling onto its side when it is down.
 */
export class WolfAnimation extends BodyAnimation {
	public static override order = Order.present - 1;

	/** Cycles of the gait gone, from the distance moved. */
	private _phase = 0;
	private _speed = 0;
	private _gait:Gait = GAITS[0]!;
	private _was:{ x:number; z:number; yaw:number } | undefined;
	/** Its model's skeleton, read the first time it is drawn. */
	private _skeleton:WolfSkeleton | undefined;
	/** What it is doing (a gait's name, `stand`, `bite`, `fall`), the pose it showed when that began, and when. */
	private _doing = '';
	private _from:WolfPose | undefined;
	private _since = 0;
	private _last:WolfPose | undefined;
	private _bite:{ t0:number; seconds:number } | undefined;
	private _fall:{ t0:number; side:number } | undefined;
	/** Its own offset into the idle's slow cycles, so a pack does not breathe as one. */
	private readonly _idleAt = Math.random() * 100;

	/** Starts a bite for fight `verb`, its jaws closing `windUp` seconds from now. Every verb is a bite. */
	public override strike(verb:string, windUp:number):void {
		this._bite = { t0: this.gameObject.world!.time, seconds: Math.max(windUp, 0.1) / BITE_HIT };
	}

	public override lateUpdate(dt:number):void {
		const root = this.gameObject.getComponent(MeshRenderer)?.mesh;
		if (!root) {
			return;
		}
		const now = this.gameObject.world!.time;
		const skeleton = this._skeleton ??= skeletonOf(root);
		this.showHurt();
		this.track(skeleton, dt);
		const [doing, pose] = this.target(skeleton, now);
		if (doing !== this._doing) {
			this._doing = doing;
			this._from = this._last;
			this._since = now;
		}
		const w = Math.min(1, (now - this._since) / FADE);
		const shown = this._from && w < 1 ? blendPose(this._from, pose, w) : pose;
		applyPose(root, shown);
		this._last = shown;
	}

	/**
	 * Moves the gait on by the distance gone ahead this frame, and follows the speed. Turning on the spot counts as the
	 * way its feet go round it, half its length out, so they step round instead of sliding.
	 */
	private track(skeleton:WolfSkeleton, dt:number):void {
		const { position: p, yaw } = this.gameObject.transform;
		const was = this._was ?? { x: p.x, z: p.z, yaw };
		this._was = { x: p.x, z: p.z, yaw };
		const dx = p.x - was.x;
		const dz = p.z - was.z;
		if (Math.hypot(dx, dz) > JUMP || dt <= 0) {
			return;
		}
		const ahead = -dx * Math.sin(yaw) - dz * Math.cos(yaw);
		const halfLength = (skeleton.front.end.z - skeleton.hind.paw.z) / 2;
		const turned = Math.abs(Math.atan2(Math.sin(yaw - was.yaw), Math.cos(yaw - was.yaw))) * halfLength * skeleton.meters;
		this._speed += ((Math.hypot(dx, dz) + turned) / dt - this._speed) * Math.min(1, SPEED_FOLLOW * dt);
		this._gait = gaitFor(this._speed, this._gait);
		this._phase += (ahead + turned) / (this._gait.stride * skeleton.meters);
	}

	/** What it is doing now, and the pose for it. */
	private target(skeleton:WolfSkeleton, now:number):[string, WolfPose] {
		if ((this.gameObject.getComponent(Vitals)?.hp ?? 1) <= 0) {
			this._fall ??= { t0: now, side: Math.random() < 0.5 ? 1 : -1 };
			return ['fall', fallPose((now - this._fall.t0) / FALL_SECONDS, this._fall.side)];
		}
		this._fall = undefined;
		if (this._bite && now < this._bite.t0 + this._bite.seconds) {
			return ['bite', bitePose(skeleton, (now - this._bite.t0) / this._bite.seconds)];
		}
		this._bite = undefined;
		if (this._speed < MOVING) {
			return ['stand', standPose(skeleton, now + this._idleAt)];
		}
		return [this._gait.name, movePose(skeleton, this._gait, this._phase)];
	}
}

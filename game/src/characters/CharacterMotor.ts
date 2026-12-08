import { lerpAngle, yawToward, Component, Rigidbody, type XZ } from '@arc-director/kindling';
import { Belly } from '../engine/Belly';
import { Appearance, Vitals } from '../engine/components';
import { Order } from '../engine/order';
import { facePeer } from '../director/talk-attend';
import { cueAt, stepKind } from '../audio/cue';
import { WALK_STRIDE } from './CharacterAnimation';
import { CharacterPose } from './CharacterPose';
import { NPCInput } from './NPCInput';
import { PlayerInput } from './PlayerInput';
import { PlayerPilot } from './PlayerPilot';
import { Seated } from './Seated';

/** Under this fraction of `maxSpeed`, a walker counts as held in place. */
const HELD_SPEED = 0.25;
/** Seconds held in place by someone walking the other way before stepping right to pass them. */
const HELD_FOR = 0.2;
/** How far ahead, center to center in meters, an oncoming walker can be in the way. */
const ONCOMING_REACH = 1.1;
/** How far to one side, center to center in meters, an oncoming walker is no longer in the way. */
const PASS_CLEARANCE = 0.85;
/** Headings this opposed (cosine below minus this) are walking toward each other. */
const HEAD_ON = 0.7;

export class CharacterMotor extends Component {
	public static override order = Order.motor;
	public destinationName:string | null = null;
	public destinationPoint:XZ | null = null;
	public arriveEpsilon = 0.35;
	public maxSpeed = 3.4;
	/** Distance accumulated toward the next plant. Rests halfway, where a fresh `walk` clip plants. */
	private _stepPhase = WALK_STRIDE / 2;
	/** Seconds to ease body yaw toward WASD. Staggers A+S release so we keep ~8, not 6 or 9. */
	private static readonly _faceTurn = 0.09;
	private _heading:XZ | null = null;
	/** Seconds walking without getting anywhere. */
	private _heldFor = 0;
	/** Stepping right past an oncoming walker. */
	private _passing = false;

	/** Unit direction this character means to walk this frame (not a sidestep), or `null` standing. */
	public get heading():XZ | null {
		return this._heading;
	}

	/** How fast it walks now, what it has eaten included. */
	private get speed():number {
		return this.maxSpeed * (1 + (this.gameObject.getComponent(Belly)?.haste ?? 0));
	}

	public override awake():void {
		const rb = this.gameObject.getComponent(Rigidbody);
		if (!rb) {
			return;
		}
		rb.grounded = true;
	}

	public override update(dt:number):void {
		const rb = this.gameObject.getComponent(Rigidbody);
		if (!rb) {
			return;
		}
		this._heading = null;

		const appearance = this.gameObject.getComponent(Appearance);
		const pocket = appearance?.clip === 'take' || appearance?.clip === 'give';
		const dead = (this.gameObject.getComponent(Vitals)?.hp ?? 1) <= 0;
		const player = this.gameObject.getComponent(PlayerInput);
		const piloted = this.gameObject.getComponent(PlayerPilot)?.claimed === true;

		// A body on its seat is the seat's until it has got up.
		if (pocket || dead || this.gameObject.getComponent(Seated)?.held) {
			rb.velocity.x = 0;
			rb.velocity.z = 0;
			return;
		}

		if (player && !piloted) {
			if (Math.hypot(player.moveX, player.moveZ) > 1e-6 && !this.isUp(rb)) {
				return;
			}
			rb.velocity.x = player.moveX * this.speed;
			rb.velocity.z = player.moveZ * this.speed;
			const wish = Math.hypot(player.moveX, player.moveZ);
			this._heading = wish > 1e-6 ? { x: player.moveX / wish, z: player.moveZ / wish } : null;
			this.turnTowardWish(player.moveX, player.moveZ, dt);
			return;
		}

		// AI paused stills the NPCs; the player's own acts still walk it.
		if (!this.gameObject.world?.arcDirectorOn && !piloted) {
			rb.velocity.x = 0;
			rb.velocity.z = 0;
			return;
		}

		const p = this.gameObject.transform.position;
		if (!this.gameObject.world?.terrain.tileAtWorld(p.x, p.z)) {
			rb.velocity.x = 0;
			rb.velocity.z = 0;
			return;
		}

		const dest = this.resolveDestination();
		if (!dest) {
			rb.velocity.x = 0;
			rb.velocity.z = 0;
			facePeer(this.gameObject, dt);
			return;
		}
		if (!this.gameObject.world?.terrain.tileAtWorld(dest.x, dest.z)) {
			rb.velocity.x = 0;
			rb.velocity.z = 0;
			return;
		}
		const dx = dest.x - p.x;
		const dz = dest.z - p.z;
		const dist = Math.hypot(dx, dz);
		if (dist <= this.arriveEpsilon) {
			rb.velocity.x = 0;
			rb.velocity.z = 0;
			facePeer(this.gameObject, dt);
			return;
		}
		if (!this.isUp(rb)) {
			return;
		}
		const ux = dx / dist;
		const uz = dz / dist;
		this._heading = { x: ux, z: uz };
		// Held head-on by someone walking the other way: both step to their right, as fast, until they pass.
		const [vx, vz] = this.passing(rb, ux, uz, dt) ? [-uz, ux] : [ux, uz];
		rb.velocity.x = vx * this.speed;
		rb.velocity.z = vz * this.speed;
		this.gameObject.transform.yaw = yawToward(dx, dz);
	}

	/** Whether it may set off, up from any pose of the whole body; until then it stands still. */
	private isUp(rb:Rigidbody):boolean {
		const up = this.gameObject.getComponent(CharacterPose)?.emote.rise() ?? true;
		if (!up) {
			rb.velocity.x = 0;
			rb.velocity.z = 0;
		}
		return up;
	}

	public override lateUpdate(dt:number):void {
		const world = this.gameObject.world;
		const rb = this.gameObject.getComponent(Rigidbody);
		if (!world || !rb) {
			return;
		}
		const speed = rb.speed;
		if (speed < 0.55) {
			this._stepPhase = WALK_STRIDE / 2;
			return;
		}
		this._stepPhase += speed * dt;
		if (this._stepPhase < WALK_STRIDE) {
			return;
		}
		this._stepPhase %= WALK_STRIDE;
		const p = this.gameObject.transform.position;
		cueAt(world, stepKind(world, p.x, p.z), this.gameObject, 0.52 + Math.random() * 0.22);
	}

	/** Whether to step right this frame: held in place with someone in the way walking the other way, until clear of them. */
	private passing(rb:Rigidbody, ux:number, uz:number, dt:number):boolean {
		const p = this.gameObject.transform.position;
		const moved = Math.hypot(p.x - rb.prevX, p.z - rb.prevZ);
		this._heldFor = moved < HELD_SPEED * this.speed * dt ? this._heldFor + dt : 0;
		this._passing = this.oncoming(ux, uz) && (this._passing || this._heldFor >= HELD_FOR);
		return this._passing;
	}

	/** Someone just ahead, in the way of walking along `ux`, `uz`, walking the other way. */
	private oncoming(ux:number, uz:number):boolean {
		const p = this.gameObject.transform.position;
		let found = false;
		const near = { minX: p.x - ONCOMING_REACH, maxX: p.x + ONCOMING_REACH, minZ: p.z - ONCOMING_REACH, maxZ: p.z + ONCOMING_REACH };
		this.gameObject.world?.forEachNear(near, (go) => {
			const other = go === this.gameObject ? null : go.getComponent(CharacterMotor)?.heading;
			if (found || !other || other.x * ux + other.z * uz > -HEAD_ON) {
				return;
			}
			const ox = go.transform.position.x - p.x;
			const oz = go.transform.position.z - p.z;
			const ahead = ox * ux + oz * uz;
			found = ahead > 0 && ahead < ONCOMING_REACH && Math.abs(oz * ux - ox * uz) < PASS_CLEARANCE;
		});
		return found;
	}

	private turnTowardWish(moveX:number, moveZ:number, dt:number):void {
		if (Math.hypot(moveX, moveZ) < 1e-6) {
			return;
		}
		const k = 1 - Math.exp(-dt / CharacterMotor._faceTurn);
		this.gameObject.transform.yaw = lerpAngle(
			this.gameObject.transform.yaw,
			yawToward(moveX, moveZ),
			k,
		);
	}

	private resolveDestination():XZ | null {
		if (this.destinationPoint) {
			return this.destinationPoint;
		}
		const npc = this.gameObject.getComponent(NPCInput);
		if (npc?.destinationPoint) {
			return npc.destinationPoint;
		}
		const name = this.destinationName;
		if (!name || !this.gameObject.world) {
			return null;
		}
		const named = this.gameObject.world.findNamed(name);
		if (named && this.gameObject.world.npcCanSee(named)) {
			return { x: named.transform.position.x, z: named.transform.position.z };
		}
		return null;
	}
}

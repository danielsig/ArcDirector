import { holdInHand } from '@arc-director/kindling';
import { bindMesh } from '../../engine/demo-mesh-renderer';
import { CharacterAnimation } from '../CharacterAnimation';
import { drinkLook, type HeldLook } from '../HeldProps';
import { Seated } from '../Seated';
import { THREE, create, holdAt, humanBone, type Hand, HeldProps, UP, aheadOf, heightOf, turnBy, PoseMove } from './pose-body';

/**
 * A sip, as shares of `SIP_SECONDS`: the cup is at the mouth by `AT_MOUTH`, tipped from `TILT_UP` to `TILT_SIP` radians
 * until `SIPPED`, and back where it was at the end.
 */
const SIP_SECONDS = 3.2;
const AT_MOUTH = 0.3;
const SIPPED = 0.65;
const TILT_UP = 0.5;
const TILT_SIP = 1.1;
/** Where the lips are from the head's joint, as fractions of height: ahead and up. */
const MOUTH = { ahead: 0.062, up: 0.02 };
/** Seconds between sips at a table: `SIP_GAP` times one-half to one-and-a-half, drawn for each. */
const SIP_GAP = 20;
/** Where the elbow goes as the cup is lifted (m): down by the ribs from the head, out and a little ahead. */
const ELBOW_LIFTED = { down: 0.4, out: 0.22, ahead: 0.05 };
/** A body's own right, the axis a cup tips toward the lips about. */
const RIGHT = new THREE.Vector3(1, 0, 0);

/** The cup shown, the hand holding it, and what it is. */
interface Cup {
	prop:THREE.Object3D;
	root:THREE.Object3D;
	hand:Hand;
	look:HeldLook;
}

/**
 * Drinking: a cup in a free hand, standing on the table before someone sat at one (`Seated.table`) and lifted to the
 * mouth for a sip now and then, and for each drink used (`sip`), seated or standing. A move, a line's gesture or
 * getting up lowers it; a fall drops it.
 */
export class Drink extends PoseMove<{ t0:number; look:HeldLook }> {
	private _cup:Cup | null = null;
	/** When the next sip at a table is due; 0 until one is drawn. */
	private _nextSip = 0;

	/** Lifts a drink of item def `defID` to the mouth, if it is one drunk from. */
	public sip(defID:string):void {
		const look = drinkLook(defID);
		if (look) {
			this.current = { t0: this.now, look };
		}
	}

	public override dispose():void {
		this.putDown();
	}

	public override update(root:THREE.Object3D, alive:boolean):void {
		const seated = this.go.getComponent(Seated);
		const table = alive ? seated?.table : undefined;
		const hand = this.freeHand();
		if (!alive || !hand || (seated?.held && !seated.resting)) {
			this.current = null;
			this.putDown();
			return;
		}
		if (this.current && (this.body.movesBusy(this) || this.go.getComponent(CharacterAnimation)?.isGesturing)) {
			this.lower();
		}
		const resting = table ? seated!.tableArms : 0;
		if (table && !this.current && resting > 0.99 && this.go.isInSight) {
			this.sipNow();
		}
		const look = this.current?.look ?? (table ? drinkLook() : undefined);
		// The cup comes as the forearms first go to the table, and stays in the hand through a gesture.
		if (!look || (!this.current && resting <= 0.01 && !this._cup) || !this.go.isInSight) {
			this.putDown();
			return;
		}
		const cup = this.hold(root, hand, look);
		if (!cup) {
			return;
		}
		const u = this.current ? (this.now - this.current.t0) / SIP_SECONDS : 1;
		if (u >= 1) {
			this.current = null;
		}
		const lift = u < AT_MOUTH ? THREE.MathUtils.smoothstep(u, 0, AT_MOUTH) : 1 - THREE.MathUtils.smoothstep(u, SIPPED, 1);
		const tilt = THREE.MathUtils.lerp(TILT_UP, TILT_SIP, THREE.MathUtils.smoothstep(u, AT_MOUTH, SIPPED));
		const lifted = this.atMouth(root, cup, tilt);
		if (!lifted) {
			return;
		}
		if (table) {
			const down = this.onTable(cup, seated!, table);
			holdAt(root, hand, cup.prop, {
				at: down.at.lerp(lifted.at, lift),
				turn: down.turn.slerp(lifted.turn, lift),
				elbow: down.elbow!.lerp(lifted.elbow!, lift),
			}, Math.max(resting, lift));
			return;
		}
		// Standing, it comes up from wherever the clip has the hand.
		holdAt(root, hand, cup.prop, lifted, lift);
	}

	/** Draws when the next sip at the table is, each body its own, and takes it when it is due. */
	private sipNow():void {
		const world = this.go.world!;
		if (this._nextSip === 0 || world.time >= this._nextSip) {
			if (this._nextSip !== 0) {
				this.current = { t0: this.now, look: drinkLook()! };
			}
			this._nextSip = world.time + SIP_GAP * (0.5 + world.chance(`${this.go.id} sip`));
		}
	}

	/** Brings the sip under way down from where it is, without a jump. */
	private lower():void {
		const sip = this.current!;
		const u = (this.now - sip.t0) / SIP_SECONDS;
		if (u > SIPPED) {
			return;
		}
		const lift = u < AT_MOUTH ? THREE.MathUtils.smoothstep(u, 0, AT_MOUTH) : 1;
		sip.t0 = this.now - (1 - lift * (1 - SIPPED)) * SIP_SECONDS;
	}

	/** The cup in `hand`, put there if it is not yet. */
	private hold(root:THREE.Object3D, hand:Hand, look:HeldLook):Cup | null {
		const cup = this._cup;
		if (cup?.root === root && cup.hand === hand && cup.look === look) {
			return cup;
		}
		this.putDown();
		bindMesh(look.meshID);
		const prop = create(look.meshID);
		if (!prop || !holdInHand(root, hand, prop, look.grip)) {
			return null;
		}
		this._cup = { prop, root, hand, look };
		return this._cup;
	}

	private putDown():void {
		this._cup?.prop.removeFromParent();
		this._cup = null;
	}

	/** The cup at the lips, tipped `tilt` radians toward them, the elbow down by the ribs. */
	private atMouth(root:THREE.Object3D, cup:Cup, tilt:number):{ at:THREE.Vector3; turn:THREE.Quaternion; elbow?:THREE.Vector3 } | null {
		const head = humanBone(root, 'head');
		if (!head) {
			return null;
		}
		root.updateMatrixWorld(true);
		const height = heightOf(this.go);
		const ahead = aheadOf(this.go, 1);
		const out = this.side(cup.hand);
		const turn = turnBy(cup.hand, new THREE.Quaternion().setFromAxisAngle(RIGHT, tilt), ahead);
		const lips = head.getWorldPosition(new THREE.Vector3()).addScaledVector(ahead, MOUTH.ahead * height).addScaledVector(UP, MOUTH.up * height);
		const mouth = cup.look.mouth ?? cup.look.grip.handle ?? new THREE.Vector3();
		const at = lips.sub(mouth.clone().sub(cup.look.grip.handle ?? new THREE.Vector3()).applyQuaternion(turn));
		const elbow = head.getWorldPosition(new THREE.Vector3()).addScaledVector(UP, -ELBOW_LIFTED.down).addScaledVector(out, ELBOW_LIFTED.out).addScaledVector(ahead, ELBOW_LIFTED.ahead);
		return { at, turn, elbow };
	}

	/** The cup standing upright on `table` in the hand at the end of the forearm lying there ({@link Seated.forearmOn}). */
	private onTable(cup:Cup, seated:Seated, table:NonNullable<Seated['table']>):{ at:THREE.Vector3; turn:THREE.Quaternion; elbow?:THREE.Vector3 } {
		const { elbow, wrist } = seated.forearmOn(cup.hand);
		const turn = turnBy(cup.hand, new THREE.Quaternion(), aheadOf(this.go, 1));
		// The fist round the handle where the wrist would lie: the hand turned to it keeps the elbow down on the top.
		const at = new THREE.Vector3(wrist.x, table.top + (cup.look.grip.handle?.y ?? 0), wrist.z);
		return { at, turn, elbow: elbow.clone() };
	}

	/** The world direction out to `hand`'s side. */
	private side(hand:Hand):THREE.Vector3 {
		const ahead = aheadOf(this.go, 1);
		return new THREE.Vector3().crossVectors(ahead, UP).multiplyScalar(hand === 'right' ? 1 : -1);
	}

	/** The hand that holds nothing, the right first; none if both are full. */
	private freeHand():Hand | undefined {
		const held = this.go.getComponent(HeldProps);
		return !held?.prop('right') ? 'right' : !held.prop('left') ? 'left' : undefined;
	}
}

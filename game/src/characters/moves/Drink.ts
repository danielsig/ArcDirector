import { holdInHand, restTurn, type GameObject } from '@arc-director/kindling';
import { bindMesh } from '../../engine/demo-mesh-renderer';
import { characterModel } from '../../render/character-models';
import { CharacterAnimation } from '../CharacterAnimation';
import { drinkLook, type HeldLook } from '../HeldProps';
import { Seated } from '../Seated';
import { getDef } from '../../items/defs';
import { findCarried } from '../../items/inventory';
import type { ItemInstance } from '../../items/instance';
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
/** Where the lips are from the head's joint, as fractions of height: ahead and up of a head held as at rest. A model's own `lips` come first. */
const MOUTH = { ahead: 0.06, up: -0.005 };
/** Seconds between sips at a table: `SIP_GAP` times one-half to one-and-a-half, drawn for each. */
const SIP_GAP = 20;
/** Where the elbow goes as the cup is lifted (m): down by the ribs from the head, out and a little ahead. */
const ELBOW_LIFTED = { down: 0.4, out: 0.22, ahead: 0.05 };
/** A body's own right, the axis a cup tips toward the lips about. */
const RIGHT = new THREE.Vector3(1, 0, 0);
/** What a point of a cup becomes in its mirror image: across its own x. */
const MIRROR = new THREE.Vector3(-1, 1, 1);

/** The cup shown, the hand holding it, and what it is: where the fist closes on it and where the lips go, in its own space. */
interface Cup {
	prop:THREE.Object3D;
	root:THREE.Object3D;
	hand:Hand;
	look:HeldLook;
	handle:THREE.Vector3;
	mouth:THREE.Vector3;
}

/**
 * Drinking: the drink someone sat at a table carries (`ItemDef` `Drink`) in a free hand, standing on the table before
 * them (`Seated.table`) and lifted to the mouth for a sip now and then, and anything drunk from lifted for each use
 * (`sip`), seated or standing. A move, a line's gesture or getting up lowers it; a fall, or the drink gone, takes it away.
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
		const drink = table && carriedDrink(this.go);
		const tableLook = drink ? drinkLook(drink.defID) : undefined;
		const resting = tableLook ? seated!.tableArms : 0;
		if (tableLook && !this.current && resting > 0.99 && this.go.isInSight) {
			this.sipNow(tableLook);
		}
		const look = this.current?.look ?? tableLook;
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
		if (table && tableLook) {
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

	/** Draws when the next sip at the table is, each body its own, and takes it from the cup that `look`s so when it is due. */
	private sipNow(look:HeldLook):void {
		const world = this.go.world!;
		if (this._nextSip === 0 || world.time >= this._nextSip) {
			if (this._nextSip !== 0) {
				this.current = { t0: this.now, look };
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
		const model = create(look.meshID);
		if (!model) {
			return null;
		}
		// The left holds the cup's mirror image, its handle out to the left as the right's is out to the right: a turn alone would set the handle in.
		const prop = hand === 'left' ? mirrorImage(model) : model;
		const handle = look.grip.handle?.clone() ?? new THREE.Vector3();
		const mouth = look.mouth?.clone() ?? handle.clone();
		if (hand === 'left') {
			handle.multiply(MIRROR);
			mouth.multiply(MIRROR);
		}
		if (!holdInHand(root, hand, prop, { handle, turn: look.grip.turn })) {
			return null;
		}
		this._cup = { prop, root, hand, look, handle, mouth };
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
		// Where the head turns them: bowed over a table, the lips come down and in.
		const rest = restTurn(root, head.name);
		const bowed = rest ? head.getWorldQuaternion(new THREE.Quaternion()).multiply(root.getWorldQuaternion(new THREE.Quaternion()).multiply(rest).invert()) : new THREE.Quaternion();
		const { ahead: forward, up } = characterModel(root.userData.meshID as string)?.lips ?? { ahead: MOUTH.ahead * height, up: MOUTH.up * height };
		const lips = ahead.clone().multiplyScalar(forward).addScaledVector(UP, up).applyQuaternion(bowed).add(head.getWorldPosition(new THREE.Vector3()));
		const at = lips.sub(cup.mouth.clone().sub(cup.handle).applyQuaternion(turn));
		const elbow = head.getWorldPosition(new THREE.Vector3()).addScaledVector(UP, -ELBOW_LIFTED.down).addScaledVector(out, ELBOW_LIFTED.out).addScaledVector(ahead, ELBOW_LIFTED.ahead);
		return { at, turn, elbow };
	}

	/** The cup standing upright on `table` in the hand at the end of the forearm lying there ({@link Seated.forearmOn}). */
	private onTable(cup:Cup, seated:Seated, table:NonNullable<Seated['table']>):{ at:THREE.Vector3; turn:THREE.Quaternion; elbow?:THREE.Vector3 } {
		const { elbow, wrist } = seated.forearmOn(cup.hand);
		const turn = turnBy(cup.hand, new THREE.Quaternion(), aheadOf(this.go, 1));
		// The fist round the handle where the wrist would lie: the hand turned to it keeps the elbow down on the top.
		const at = new THREE.Vector3(wrist.x, table.top + cup.handle.y, wrist.z);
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

/** The drink `go` carries, in a hand or a bag, if it has one. */
function carriedDrink(go:GameObject):ItemInstance | null {
	return findCarried(go, (item) => !!getDef(item.defID).components.Drink);
}

/**
 * Cup `model` seen in a mirror across its own x, in a group of its own that turns and moves as the model would. A cup is
 * the same front and back, so its mirror image is the cup turned half round about its upright axis: drawn so, not scaled
 * by -1, its faces and outline keep their sides.
 */
function mirrorImage(model:THREE.Object3D):THREE.Object3D {
	const image = new THREE.Group();
	model.rotateY(Math.PI);
	image.add(model);
	return image;
}

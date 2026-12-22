import { CameraRig, MOUSE_LEFT, TOUCH_TAP, yawToForward, yawToward, Component, type GameObject, type Input, type XZ } from '@arc-director/kindling';
import * as THREE from 'three';
import { pascalCase, type JsonValue } from 'arc-director';
import { clamp } from 'arc-director/utils';
import { Bodiless, Guard, HumanBody, Appearance, Named, Vitals, idOf } from '../engine/components';
import { attackFor } from '../director/fight';
import { inReach, strikeWith } from '../items/use';
import { BodyAnimation } from './BodyAnimation';
import { CharacterPose } from './CharacterPose';
import { Order } from '../engine/order';
import { aimAlong, aimTarget } from './aim';
import { carryBags, slotItem } from '../items/inventory';
import { itemID, type ItemInstance } from '../items/instance';
import { itemInHeldSlot, putAwayHeld, swapHeldHands, toggleHeld } from '../items/equip';
import { nearestPickup } from '../items/pickup';
import { PlayerPilot } from './PlayerPilot';
import { Reading } from './Reading';
import { overWater, Seated } from './Seated';
import { examineWorld } from '../director/perception';
import { Chest, interactChest } from '../kit/chests/chest';
import { Door, interactDoor } from '../kit/door/door';
import { QuestBoard } from '../kit/furniture/QuestBoard';
import { Furniture, occupantNames } from '../kit/furniture/furniture';
import { nameList } from '../director/names';
import type { Sense } from '../kit/thing';

const YAW_SENS = 0.0024;
/** A held guard: renewed this far ahead each frame Shift is down; the pose holds it up this long at most. */
const GUARD_REFRESH = 0.1;
const GUARD_HELD = 3600;
/** How many times faster a bodiless player moves with Shift down. */
const CAMERA_RUSH = 3;
/** What the player does with each kind of furniture it uses. */
const REST_VERBS:{ readonly [kind in Furniture['kind']]:string } = { chair: 'sit', bed: 'sleep', cart: 'enter' };

/** Whether `codes` hold one of their keys down: 1 if so, else 0. */
function held(input:Input, ...codes:string[]):number {
	return codes.some((code) => input.key(code)) ? 1 : 0;
}

/**
 * How the player's hand works the controls of what it sits in, by the control's kind: what it is set to each frame,
 * from the keys and the pad. Gestures (a double tap, a long press) are made out here, never by the controls.
 */
const BINDINGS:{ readonly [kind:string]:(input:Input)=>JsonValue } = {
	// Up and down, by W and S or the left stick.
	lever: (input) => clamp(held(input, 'KeyW') - held(input, 'KeyS') + input.axis('PadLeftY'), -1, 1),
};

export class PlayerInput extends Component {
	public static override order = Order.playerInput;
	public moveX = 0;
	public moveZ = 0;
	public lookYaw = 0;
	public selected = 0;
	public cursorName = '';
	/** When the next swing may start. */
	private _readyAt = 0;
	private _guarding = false;
	/** The controls its hand works now, each by its panel and its name ({@link BINDINGS}). */
	private _working:readonly [string, string][] = [];
	/** The shot being drawn: when the draw began, and whether the trigger is let go (it looses once fully drawn). */
	private _draw:{ t0:number; released:boolean } | null = null;

	/** Tagged so for watches (`me is "played"`): what holds it is the body the player plays, whatever its mind would do. */
	public sense():Sense {
		return { tags: ['played'] };
	}

	/** False for a camera player ({@link Bodiless}): it walks and looks, nothing else. */
	public get embodied():boolean {
		return !this.gameObject.getComponent(Bodiless);
	}

	public override update(dt:number):void {
		const world = this.gameObject.world;
		if (!world) {
			this.moveX = 0;
			this.moveZ = 0;
			return;
		}
		const cam = world.findByID('MainCamera')?.getComponent(CameraRig);
		if (world.sayOpen) {
			this.moveX = 0;
			this.moveZ = 0;
			this.lowerArms();
			if (cam) {
				cam.orbitYaw = this.lookYaw;
			}
			return;
		}
		const input = world.input;
		const arrows = !world.chatTakesArrows;
		let wishX = input.stickX;
		let wishZ = input.stickY;
		if (input.key('KeyW') || (arrows && input.key('ArrowUp'))) {
			wishZ += 1;
		}
		if (input.key('KeyS') || (arrows && input.key('ArrowDown'))) {
			wishZ -= 1;
		}
		if (input.key('KeyD') || (arrows && input.key('ArrowRight'))) {
			wishX += 1;
		}
		if (input.key('KeyA') || (arrows && input.key('ArrowLeft'))) {
			wishX -= 1;
		}
		// The keys that work what it sits in do not walk it off.
		if (this.workControls(input)) {
			[wishX, wishZ] = [0, 0];
		}
		const len = Math.hypot(wishX, wishZ);
		if (len > 1e-6) {
			// A stick short of its rim walks slower.
			wishX /= Math.max(1, len);
			wishZ /= Math.max(1, len);
			this.gameObject.getComponent(Seated)?.stand();
			this.gameObject.getComponent(Reading)?.stop();
		}

		const yaw = cam?.yaw ?? 0;
		const fwd = yawToForward(yaw);
		const rightX = -fwd.z;
		const rightZ = fwd.x;
		const shift = input.key('ShiftLeft') || input.key('ShiftRight');
		const rush = shift && !this.embodied ? CAMERA_RUSH : 1;
		this.moveX = (fwd.x * wishZ + rightX * wishX) * rush;
		this.moveZ = (fwd.z * wishZ + rightZ * wishX) * rush;

		this.lookYaw += input.twist - input.lookDeltaX * YAW_SENS;
		if (cam) {
			// Fingers turning the view hold on to it; only the rest of the look eases in.
			cam.yaw += input.twist;
			cam.orbitYaw = this.lookYaw;
		}
		// The dead only look around.
		if ((this.gameObject.getComponent(Vitals)?.hp ?? 1) <= 0) {
			this.moveX = 0;
			this.moveZ = 0;
			this.lowerArms();
			return;
		}
		if (!this.embodied) {
			this.lowerArms();
			return;
		}
		// Moving takes the body back from an act it was sent on, as a click does.
		const pilot = this.gameObject.getComponent(PlayerPilot);
		if (pilot?.claimed && Math.hypot(this.moveX, this.moveZ) > 1e-6) {
			pilot.interrupt();
		}

		for (let d = 1; d <= 8; d++) {
			if (input.pressed(`Digit${d}`)) {
				this.toggleItem(d - 1);
			}
		}

		const weapon = this.heldWeapon();
		const aimed = aimTarget(world, this.gameObject, !!weapon);
		this.cursorName = aimed?.getComponent(Named)?.id ?? aimed?.name ?? '';

		const seated = this.gameObject.getComponent(Seated);
		const yielded = this.gameObject.getComponent(PlayerPilot)?.consumeYield() === true;
		const tapped = input.pressed(TOUCH_TAP) && !yielded;
		const interacted = (input.pressed('KeyE') || tapped) && this.interact(aimTarget(world, this.gameObject), tapped);
		const clicked = input.pressed('KeyF') || ((input.pressed(MOUSE_LEFT) || tapped) && !yielded && !interacted);
		const fishingSeat = seated?.resting ? world.findByID(seated.seatID) : undefined;
		if (input.pressed('KeyF') && seated && fishingSeat && !seated.asleep && overWater(fishingSeat)) {
			seated.rod = !seated.rod;
			world.setMessage(seated.rod ? 'casting a line' : 'reeling in');
			return;
		}
		// A sword in hand: Shift holds the guard up; a click stabs on the move, slices standing, cleaves with Shift.
		const sword = weapon?.Blade ? weapon : null;
		this.holdGuard(!!sword && shift && !clicked && this.gameObject.world!.time >= this._readyAt);
		if (!weapon?.Bow) {
			this.cutShot();
		}
		if (weapon?.Bow) {
			this.drawBow(weapon, clicked, input.key('KeyF') || input.key(MOUSE_LEFT), len > 1e-6, fwd);
		}
		else if (sword && clicked) {
			this.attack(sword, shift ? 'cleave' : len > 1e-6 ? 'stab' : 'slice', aimed);
		}
		else if (clicked) {
			const item = this.activeItem();
			if (item) {
				void this.act(`use(item=${itemID(item)}${aimed ? `, target=${idOf(aimed)}` : ''})`)?.then(() => this.selected = Math.max(0, this.hotbar().indexOf(item)));
			}
			else if (aimed?.getComponent(Door)) {
				world.setMessage(interactDoor(this.gameObject, aimed));
			}
			else {
				world.setMessage('empty hands');
			}
		}

		if (input.pressed('KeyT')) {
			this.gameObject.getComponent(Appearance)?.playClip('take', this.gameObject.world!.time);
		}
		if (input.pressed('KeyY')) {
			this.gameObject.getComponent(Appearance)?.playClip('give', this.gameObject.world!.time);
		}

		if (input.pressed('KeyX')) {
			world.setMessage(swapHeldHands(this.gameObject));
		}
		// H for holster: both hands empty at once.
		if (input.pressed('KeyH')) {
			world.setMessage(putAwayHeld(this.gameObject, world));
		}

		const dropped = input.pressed('KeyG') && this.activeItem();
		if (dropped) {
			this.act(`drop(item=${itemID(dropped)})`);
		}
	}

	/**
	 * Works each control of what it sits in that a binding is for ({@link BINDINGS}), set as the keys and the pad hold it
	 * this frame, and lets go of those it worked on what it sits in no more: whether any is worked now.
	 */
	private workControls(input:Input):boolean {
		const world = this.gameObject.world!;
		const seated = this.gameObject.getComponent(Seated);
		const seat = this.embodied && seated?.resting ? world.findByID(seated.seatID) : undefined;
		const panel = seat && idOf(seat);
		const rows = panel === undefined ? [] : world.controlsOn(panel).flatMap((row) => row.rows ?? [row]);
		const bound = rows.flatMap((row) => (row.control.name !== undefined && BINDINGS[row.control.kind] ? [row.control] : []));
		for (const [was, control] of this._working.filter(([one]) => one !== panel)) {
			world.releaseControl(was, control);
		}
		this._working = bound.map((control):[string, string] => [panel!, control.name!]);
		for (const control of bound) {
			const refused = world.holdControl(panel!, control.name!, BINDINGS[control.kind]!(input));
			if (refused) {
				world.setMessage(refused);
			}
		}
		return bound.length > 0;
	}

	/** Does `arc` as the player's own steps, by the rules every character keeps, and says what came of it; settles once said. */
	private act(arc:string):Promise<void> | undefined {
		const world = this.gameObject.world;
		return world?.enact(arc).then((result) => world.setMessage(result.reason ?? result.status), (err:Error) => world.setMessage(err.message));
	}

	/**
	 * Does what's at hand here: gets up, picks up, or works what is aimed at. False when there is nothing to do.
	 * A tap looks things over only with empty hands: what is in hand is for its click.
	 */
	private interact(aimed:GameObject | null, tapped:boolean):boolean {
		const world = this.gameObject.world;
		if (!world) {
			return false;
		}
		const seated = this.gameObject.getComponent(Seated);
		const loot = nearestPickup(this.gameObject);
		if (seated?.resting) {
			seated.stand();
		}
		else if (loot) {
			this.act(`pick_up(item=${pascalCase(idOf(loot))})`);
		}
		else if (aimed?.getComponent(Chest)) {
			const msg = interactChest(this.gameObject, aimed);
			world.setMessage(msg);
			if (msg.startsWith('took ')) {
				this.gameObject.getComponent(Appearance)?.playClip('take', this.gameObject.world!.time, aimed);
			}
		}
		else if (aimed?.getComponent(Door)) {
			world.setMessage(interactDoor(this.gameObject, aimed));
		}
		else if (aimed && world.controlsOn(idOf(aimed)).length > 0) {
			world.openControls(idOf(aimed));
		}
		else if (aimed?.getComponent(Furniture)) {
			this.restOn(aimed);
		}
		else if (aimed?.getComponent(QuestBoard)) {
			world.readBoard(idOf(aimed));
		}
		else if (aimed && !(tapped && this.handItem())) {
			// Anything else aimed at is looked over, as an NPC's `examine` would; long reads stay up longer.
			const seen = examineWorld(aimed);
			world.setMessage(seen, Math.max(3.2, seen.length / 15));
		}
		else {
			return false;
		}
		return true;
	}

	/** Walks to beside `seat` and sits on it or lies down in it, as an NPC would, unless someone already has. With no director to walk it, it settles from where it stands. */
	private restOn(seat:GameObject):void {
		const world = this.gameObject.world;
		const on = occupantNames(seat);
		if (!world || seat.getComponent(Furniture)!.placeFor(this.gameObject) < 0) {
			world?.setMessage(`${nameList(on)} ${on.length > 1 ? 'are' : 'is'} there`);
			return;
		}
		const verb = REST_VERBS[seat.getComponent(Furniture)!.kind];
		world.enact(`${verb}(target=${seat.id})`).then(
			(result) => {
				if (result.status !== 'ok' && result.reason) {
					world.setMessage(result.reason);
				}
			},
			() => this.gameObject.getComponent(Seated)?.settle(seat),
		);
	}

	/** The selected item when it is in hand. */
	private handItem():ItemInstance | null {
		const item = this.activeItem();
		return item && itemInHeldSlot(this.gameObject, item) ? item : null;
	}

	/** The selected item when it is a weapon in hand. */
	private heldWeapon():ItemInstance | null {
		const item = this.handItem();
		return item?.Weapon ? item : null;
	}

	/** Faces `target` and plays `verb`'s move with `weapon` at them; the blow lands once the wind-up is done. */
	private attack(weapon:ItemInstance, verb:string, target:GameObject | null):void {
		const world = this.gameObject.world;
		if (!world || world.time < this._readyAt) {
			return;
		}
		const { castTime, cooldown } = attackFor(verb, undefined);
		this._readyAt = this.gameObject.world!.time + castTime + cooldown;
		if (target) {
			this.face(target);
		}
		this.gameObject.getComponent(BodyAnimation)?.strike(verb, castTime, target ?? undefined);
		world.after(castTime, () => this.land(weapon, verb, target));
	}

	/**
	 * A bow in hand: a click starts the draw (standing still), and letting go looses it once fully
	 * drawn; moving lowers it. All the while it turns on whoever stands nearest the line straight
	 * ahead of the camera, or along that line when no one does.
	 */
	private drawBow(bow:ItemInstance, clicked:boolean, held:boolean, moving:boolean, forward:XZ):void {
		const world = this.gameObject.world;
		if (moving) {
			this.cutShot();
		}
		if (!world || moving || (!this._draw && (!clicked || world.time < this._readyAt))) {
			return;
		}
		const { castTime, cooldown } = attackFor('shoot', undefined);
		const range = bow.Weapon!.range;
		const target = aimAlong(world, this.gameObject, forward, range) ?? this.groundAhead(forward, range);
		const pose = this.gameObject.getComponent(CharacterPose);
		this.face(target);
		if (!this._draw) {
			this._draw = { t0: world.time, released: false };
			pose?.bow.shoot(target, castTime, true);
			return;
		}
		pose?.bow.aim(target);
		this._draw.released ||= !held;
		if (this._draw.released && world.time >= this._draw.t0 + castTime) {
			this._draw = null;
			this._readyAt = world.time + cooldown;
			this.land(bow, 'shoot', target);
		}
	}

	/** Lowers the bow being drawn, its arrow unloosed. */
	private cutShot():void {
		if (this._draw) {
			this._draw = null;
			this.gameObject.getComponent(CharacterPose)?.resolve('cut');
		}
	}

	/** Lowers the guard and the bow: the dead, the bodiless and the talking fight no more. */
	private lowerArms():void {
		this.holdGuard(false);
		this.cutShot();
	}

	/**
	 * The blow of `verb` with `weapon` lands on `target`: now, or for a shot once its arrow gets
	 * there (wide of them when out of reach, into the ground at a spot).
	 */
	private land(weapon:ItemInstance, verb:string, target:GameObject | THREE.Vector3 | null):void {
		const world = this.gameObject.world;
		const pose = this.gameObject.getComponent(CharacterPose);
		// A swing of the player's is an attack to what fires on one (an item's effects), as an NPC's is, hit or miss.
		world?.reportStep(this.gameObject, 'attack', target && !(target instanceof THREE.Vector3) ? { target: idOf(target) } : {});
		if (!world || !target || target instanceof THREE.Vector3) {
			pose?.resolve('miss');
			return;
		}
		const flight = pose?.flightTime() ?? 0;
		pose?.resolve(inReach(this.gameObject, weapon, target, verb) ? 'hit' : 'miss');
		world.after(flight, () => world.setMessage(strikeWith(this.gameObject, weapon, target, verb)));
	}

	/** Turns the body to face `target` now. */
	private face(target:GameObject | THREE.Vector3):void {
		const to = target instanceof THREE.Vector3 ? target : target.transform.position;
		const p = this.gameObject.transform.position;
		this.gameObject.transform.yaw = yawToward(to.x - p.x, to.z - p.z);
	}

	/** The ground `range` m off along `forward`: where a shot at no one lands. */
	private groundAhead(forward:XZ, range:number):THREE.Vector3 {
		const p = this.gameObject.transform.position;
		const x = p.x + forward.x * range;
		const z = p.z + forward.z * range;
		return new THREE.Vector3(x, this.gameObject.world?.terrain.sample(x, z)?.worldY ?? p.y, z);
	}

	/** Keeps the guard up while `up`, and lowers it when not. */
	private holdGuard(up:boolean):void {
		if (up) {
			this.gameObject.getOrAddComponent(Guard).raise(GUARD_REFRESH);
		}
		if (up !== this._guarding) {
			this._guarding = up;
			this.gameObject.getComponent(CharacterPose)?.sword.guard(up ? GUARD_HELD : 0);
		}
	}

	public hotbar():ItemInstance[] {
		const list:ItemInstance[] = [];
		const body = this.gameObject.getComponent(HumanBody);
		if (body) {
			const left = slotItem(body, 'hands.left.held');
			const right = slotItem(body, 'hands.right.held');
			if (left) {
				list.push(left);
			}
			if (right && right !== left) {
				list.push(right);
			}
		}
		for (const bag of carryBags(this.gameObject)) {
			for (const it of bag.contents) {
				list.push(it);
			}
		}
		return list;
	}

	/** Takes the hotbar's `index`th item in hand, selected, or puts it back; what cannot be held is only selected. */
	public toggleItem(index:number):void {
		const world = this.gameObject.world;
		const item = this.hotbar()[index];
		if (!world || !item || (this.gameObject.getComponent(Vitals)?.hp ?? 1) <= 0) {
			return;
		}
		if (item.Equipable) {
			world.setMessage(toggleHeld(this.gameObject, item, world));
		}
		const kept = !item.Equipable || itemInHeldSlot(this.gameObject, item);
		this.selected = kept ? Math.max(0, this.hotbar().indexOf(item)) : 0;
	}

	public activeItem():ItemInstance | null {
		const bar = this.hotbar();
		if (bar.length === 0) {
			return null;
		}
		return bar[this.selected % bar.length] ?? bar[0];
	}
}

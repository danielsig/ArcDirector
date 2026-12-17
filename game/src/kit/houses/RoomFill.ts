import { Component, GameObject } from '@arc-director/kindling';
import { Light } from '../../engine/components';
import { Order } from '../../engine/order';
import { isRoomLight } from '../torches/torch';
import { Interior } from './interior';

/**
 * A fill's light: warm, steady and casting no shadow; as bright as a `share` of the one light it fills for, reaching
 * across the whole room, `below` m under the ceiling, and set `away` of the way from the room's middle toward the side
 * that light is not on.
 */
const FILL = { color: 0xffb27a, share: 0.12, decay: 1, below: 0.35, away: 0.5 } as const;
/** How often a fill looks again at what lights its room, at the most, once anything was added or taken away (s). */
const RECOUNT = 1;

/**
 * The fill light of a roofed room (its parent's {@link Interior}) that one light alone lights, a hearth or a torch: dim,
 * casting no shadow, under the ceiling on the far side of the room's middle from that light, so the room's far side is
 * not black. It burns while that light burns, at a share of its brightness. A room that two lights or none light has
 * no fill.
 */
export class RoomFill extends Component {
	// After what lights the room sets its light (`torch`), before the lights show (`light`).
	public static override order = Order.fill;
	public static override restsUnseen = true;

	/** The one light of the room, while it has one. */
	private _main:Light | undefined;
	/** The world's `structure` when the room's lights were last counted, and when they may be counted again. */
	private _counted = -1;
	private _countAt = -Infinity;

	/** A fill for the room `house` holds, as its child. */
	public static addTo(house:GameObject):void {
		const go = new GameObject(`${house.id}_fill`, 'RoomFill');
		go.addComponent(Light, { color: FILL.color, decay: FILL.decay, castShadow: false, intensityFlicker: 0, enabled: false });
		go.addComponent(RoomFill);
		go.parent = house;
	}

	public override update():void {
		const world = this.gameObject.world!;
		if (world.structure !== this._counted && world.time >= this._countAt) {
			this._counted = world.structure;
			this._countAt = world.time + RECOUNT;
			this.recount();
		}
		const light = this.gameObject.getComponent(Light)!;
		const main = this._main;
		light.enabled = !!main?.enabled && main.gameObject.world === world;
		if (light.enabled) {
			light.intensity = main!.intensity * FILL.share;
		}
	}

	/** Finds the room's one light, if one alone lights it, and hangs the fill across the room from it. */
	private recount():void {
		const room = this.gameObject.parent?.getComponent(Interior);
		const lights = room ? this.roomLights(room) : [];
		this._main = lights.length === 1 ? lights[0] : undefined;
		if (!room || !this._main) {
			return;
		}
		const { minX, maxX, minZ, maxZ } = room.wings[0] ?? room.bounds;
		const middle = { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2 };
		const from = this._main.gameObject.transform.position;
		const away = { x: middle.x + (middle.x - from.x) * FILL.away, z: middle.z + (middle.z - from.z) * FILL.away };
		const at = room.isInside(away.x, away.z) ? away : middle;
		const { position } = this.gameObject.transform;
		position.x = at.x;
		position.y = room.gameObject.transform.position.y + room.ceiling - FILL.below;
		position.z = at.z;
		const b = room.bounds;
		this.gameObject.getComponent(Light)!.range = Math.hypot(b.maxX - b.minX, b.maxZ - b.minZ);
	}

	/** The lights inside `room` ({@link isRoomLight}), on or off. */
	private roomLights(room:Interior):Light[] {
		const lights:Light[] = [];
		for (const go of this.gameObject.world!.objects) {
			const light = go.getComponent(Light);
			const p = go.transform.position;
			if (light && isRoomLight(go, light) && room.isInside(p.x, p.z)) {
				lights.push(light);
			}
		}
		return lights;
	}
}

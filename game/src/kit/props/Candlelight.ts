import * as THREE from 'three';
import { Component, type World } from '@arc-director/kindling';
import { Light } from '../../engine/components';
import { Order } from '../../engine/order';
import { isInSunlight } from '../torches/torch';

/** How many candlelights burn at once, the nearest the camera, and how near it they must be (m). */
const NEAREST = 6;
const REACH = 12;
/** How often the nearest are found again (s). */
const RANK_EVERY = 0.5;

/** When each world's candlelights are next ranked. */
const rankAt = new WeakMap<World, number>();
const eye = new THREE.Vector3();

/**
 * The tiny light of a lit candle or lantern among the dressing (`PROP_LIGHT`), on its own object at the flame: warm,
 * dim, flickering, reaching about a pace and casting no shadow, so it lights no room (`isRoomLight`), but in a house
 * whose flames light it all (`EntityLegend.flamesLightRoom`): there it reaches every wall and casts shadows. Only the
 * {@link NEAREST} nearest the camera burn, so a town's candles take few of the renderer's light slots; farther, a
 * candle glows in its flame alone. It burns where a torch would: out of the sun.
 */
export class Candlelight extends Component {
	public static override order = Order.torch;
	public static override restsUnseen = true;
	/** How bright its light is, before it flickers. */
	public baseIntensity = 2.5;

	/** Whether it is among the nearest the camera. */
	private _isNear = false;

	/** Finds again, a few times a second, which of the world's candlelights are the nearest the camera. */
	public static update(dt:number, list:readonly Candlelight[]):void {
		const world = list[0]?.gameObject.world;
		const camera = world?.renderer?.findCamera()?.native;
		if (!world || !camera || world.time < (rankAt.get(world) ?? -Infinity)) {
			return;
		}
		rankAt.set(world, world.time + RANK_EVERY);
		camera.getWorldPosition(eye);
		const distances = new Map(list.map((c) => {
			const p = c.gameObject.transform.position;
			return [c, Math.hypot(p.x - eye.x, p.y - eye.y, p.z - eye.z)];
		}));
		const nearest = new Set([...list].filter((c) => distances.get(c)! < REACH).sort((a, b) => distances.get(a)! - distances.get(b)!).slice(0, NEAREST));
		for (const c of list) {
			c._isNear = nearest.has(c);
		}
	}

	public override update(dt:number):void {
		const light = this.gameObject.getComponent(Light);
		if (!light) {
			return;
		}
		light.enabled = this._isNear && !isInSunlight(this.gameObject);
		if (light.enabled) {
			light.intensity = this.baseIntensity * light.pulse(dt);
		}
	}
}

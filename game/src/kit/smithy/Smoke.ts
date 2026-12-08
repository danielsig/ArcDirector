import * as THREE from 'three';
import { Component, puff, puffPicture } from '@arc-director/kindling';

/** Smoke's shades, from a puff's middle to its rim: gray, thinning to nothing. */
const SMOKE_COLORS:[string, string, string] = ['rgba(92, 88, 84, 0.7)', 'rgba(118, 114, 108, 0.38)', 'rgba(140, 136, 130, 0)'];

/**
 * Smoke rising from a stack, a chimney or a fire: a gray puff every `every` seconds from `height` m over its object,
 * swelling as it climbs and drifts, then thinning away. Drawn only where the world is.
 */
export class Smoke extends Component {
	/** How high over its object the smoke comes out (m). */
	public height = 1.7;
	/** How wide the mouth it rises from is (m): a puff starts anywhere across it. */
	public across = 0.5;
	/** Seconds between puffs. */
	public every = 0.45;
	private _wait = 0;

	public override update(dt:number):void {
		const world = this.gameObject.world;
		this._wait -= dt;
		if (!world?.renderer || this._wait > 0) {
			return;
		}
		this._wait = this.every * (0.7 + 0.6 * Math.random());
		const p = this.gameObject.transform.position;
		const at = new THREE.Vector3(p.x + (Math.random() - 0.5) * this.across, p.y + this.height, p.z + (Math.random() - 0.5) * this.across);
		puff(world.native, at, Math.random() * Math.PI * 2, {
			map: puffPicture(SMOKE_COLORS),
			reach: 0.3 + 0.3 * Math.random(),
			rise: 2.2 + 0.8 * Math.random(),
			size: [0.3, 1.3 + 0.4 * Math.random()],
			life: 3.5 + Math.random(),
			thick: 0.35,
			spin: (Math.random() - 0.5) * 1.6,
			curl: (Math.random() - 0.5) * 1.2,
			delay: 0,
		});
	}
}

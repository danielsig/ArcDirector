import * as THREE from 'three';
import { Component, puff, puffPicture, type PreviewAnimator } from '@arc-director/kindling';

/** Smoke's shades, from a puff's middle to its rim: gray, thinning to nothing. */
const SMOKE_COLORS:[string, string, string] = ['rgba(92, 88, 84, 0.7)', 'rgba(118, 114, 108, 0.38)', 'rgba(140, 136, 130, 0)'];

/**
 * Smoke rising from a stack, a chimney or a fire: a gray puff every `every` seconds from `height` m over its object,
 * swelling as it climbs and drifts, then thinning away. Drawn only where the world is.
 */
export class Smoke extends Component {
	public static override restsUnseen = true;
	/** How high over its object the smoke comes out (m). */
	public height = 1.7;
	/** How wide the mouth it rises from is (m): a puff starts anywhere across it. */
	public across = 0.5;
	/** Seconds between puffs. */
	public every = 0.45;

	public override onEnable():void {
		this.gameObject.transform.object3D.userData.animate = { kind: SMOKE_ANIMATION, height: this.height, across: this.across, every: this.every };
	}

	public override update(dt:number):void {
		const world = this.gameObject.world;
		if (world?.renderer) {
			rise(world.native, this.gameObject.transform.object3D, dt);
		}
	}
}

/** What smoke animates as in a scene preview: `{ kind, height, across, every }`, as {@link Smoke} has them. */
export const SMOKE_ANIMATION = 'smoke';

interface SmokeAnimation {
	height:number;
	across:number;
	every:number;
	/** Seconds to the next puff. */
	wait?:number;
}

/** Smoke rising from `from` into `scene` as its `userData.animate` says, `dt` s on: a puff when one is due. */
function rise(scene:THREE.Object3D, from:THREE.Object3D, dt:number):void {
	const smoke = from.userData.animate as SmokeAnimation;
	smoke.wait = (smoke.wait ?? 0) - dt;
	if (smoke.wait > 0) {
		return;
	}
	smoke.wait = smoke.every * (0.7 + 0.6 * Math.random());
	const p = from.getWorldPosition(new THREE.Vector3());
	const at = new THREE.Vector3(p.x + (Math.random() - 0.5) * smoke.across, p.y + smoke.height, p.z + (Math.random() - 0.5) * smoke.across);
	puff(scene, at, Math.random() * Math.PI * 2, {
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

/** Smoke rising in a scene preview as it does in play. */
export const animateSmoke:PreviewAnimator = (object, clock) => {
	let scene = object;
	while (scene.parent) {
		scene = scene.parent;
	}
	rise(scene, object, clock.dt);
};

import * as THREE from 'three';

/** Seconds between rankings of who holds the slots. A light coming or going ranks them at once. */
const RANK_EVERY = 0.25;
/** How much more a light holding a slot is worth, so lights of about equal worth do not trade slots back and forth. */
const KEEP = 1.25;

const at = new THREE.Vector3();
const reachOf = new THREE.Sphere();

/**
 * The scene's point lights, kept at a fixed count of slots: three builds every lit shader for how many point lights
 * the scene has, and builds them all again when that changes. Every point light in the scene is the pool's to show
 * (`userData.wantsSlot = false` asks for none, as a disabled `Light` does): it is visible only while it holds a slot,
 * and the free slots hold dark spare lights far below the world. The nearest to the focus and the brightest hold the
 * slots, ranked a few times a second, and one whose reach does not touch the view holds none; the rest wait, unseen, for
 * one to free up. The count of slots is what it is given
 * and nothing else: lights lit, put out or streamed in, and the fog, never change it, so three builds the shaders once.
 *
 * It also keeps a spare for each of the `shadows` the scene's point lights cast but do not fill: a shadow cache sets those
 * casting, so the count of shadowed point lights never changes either.
 */
export class LightPool {
	/** Dark point lights holding the free slots. */
	private readonly _spares:THREE.PointLight[] = [];
	private _slotted = new Set<THREE.PointLight>();
	private _lights = new Set<THREE.PointLight>();
	private _size = 0;
	private _rankAt = -Infinity;

	/** How many slots the pool has: the point lights three builds its shaders for. */
	public get size():number {
		return this._size;
	}

	/** Lights showing, each in a slot. */
	public get lit():number {
		return this._slotted.size;
	}

	/** Lights that want a slot and wait for one. */
	public get waiting():number {
		return this._lights.size - this._slotted.size;
	}

	/** The free slots' dark lights, which a shadow cache may set casting to keep its count of shadows. */
	public get spares():readonly THREE.PointLight[] {
		return this._spares;
	}

	/**
	 * Gives this frame's `slots`, with a spare for each of the `shadows` the lights in them do not cast. `focus` is where
	 * the camera looks, `view` what it sees (a light whose reach does not touch it gets no slot), `now` the time in seconds. A change of `slots` or `shadows` has three build every lit shader again,
	 * so they follow a setting, not play. Call before rendering.
	 */
	public update(scene:THREE.Scene, focus:THREE.Vector3, now:number, { slots, shadows, view }:{ slots:number; shadows:number; view?:THREE.Frustum }):void {
		const lights = new Set<THREE.PointLight>();
		gather(scene, lights);
		const gone = [...this._slotted].filter((l) => !lights.has(l));
		const joined = [...lights].some((l) => !this._lights.has(l));
		this._lights = lights;
		const resized = slots !== this._size;
		this._size = slots;
		if (resized || joined || gone.length > 0 || now >= this._rankAt) {
			this._rankAt = now + RANK_EVERY;
			this.rank(focus, shadows, view);
		}
		for (const light of gone) {
			light.visible = false;
		}
		this.fillSpares(scene);
	}

	public dispose():void {
		for (const spare of this._spares.splice(0)) {
			spare.removeFromParent();
			spare.dispose();
		}
	}

	/**
	 * Gives the slots to the lights worth the most, keeping a free one for each of `shadows` they do not cast. A light is
	 * worth how brightly it would light the focus as it falls off with distance (its `decay`), less the farther it
	 * stands in lengths of its reach: a light that reaches far outranks a small one as far off, and a dim glow that
	 * barely falls off (moonlight spilled in a room) one far brighter that has faded out by the time it gets there.
	 */
	private rank(focus:THREE.Vector3, shadows:number, view:THREE.Frustum | undefined):void {
		const worth = new Map<THREE.PointLight, number>();
		for (const light of this._lights) {
			const d = light.getWorldPosition(at).distanceTo(focus);
			const reach = light.distance || Infinity;
			if (view && !view.intersectsSphere(reachOf.set(at, reach))) {
				continue;
			}
			const there = light.intensity / Math.max(d, 1) ** light.decay;
			worth.set(light, there / (1 + (d / reach) ** 2) * (this._slotted.has(light) ? KEEP : 1));
		}
		const slotted = new Set<THREE.PointLight>();
		let casting = 0;
		for (const light of [...worth.keys()].sort((a, b) => worth.get(b)! - worth.get(a)!)) {
			const casts = castsShadow(light) ? 1 : 0;
			if (slotted.size + 1 + Math.max(0, shadows - casting - casts) <= this._size) {
				slotted.add(light);
				casting += casts;
			}
		}
		this._slotted = slotted;
		for (const light of this._lights) {
			light.visible = this._slotted.has(light);
		}
	}

	/** Keeps a dark spare in every free slot. */
	private fillSpares(scene:THREE.Scene):void {
		const free = this._size - this._slotted.size;
		while (this._spares.length < free) {
			this._spares.push(spareLight(scene));
		}
		while (this._spares.length > free) {
			const spare = this._spares.pop()!;
			spare.removeFromParent();
			spare.dispose();
		}
	}
}

/** A dark point light far below the world, added to `scene`. */
function spareLight(scene:THREE.Scene):THREE.PointLight {
	const spare = new THREE.PointLight(0x000000, 0, 1);
	spare.position.set(0, -1000, 0);
	spare.userData.spare = true;
	scene.add(spare);
	return spare;
}

/** Whether a light asks a shadow cache for a shadow (`userData.wantsShadow`, as a `Light` sets it). */
function castsShadow(light:THREE.PointLight):boolean {
	return !!light.userData.wantsShadow;
}

/**
 * Every point light under `o` that wants a slot, but none under something hidden: three would not count it. One that
 * wants none is hidden, or three would count it.
 */
function gather(o:THREE.Object3D, out:Set<THREE.PointLight>):void {
	for (const child of o.children) {
		if (child instanceof THREE.PointLight) {
			if (child.userData.wantsSlot === false) {
				child.visible = false;
			}
			else if (!child.userData.spare) {
				out.add(child);
			}
		}
		else if (child.visible) {
			gather(child, out);
		}
	}
}

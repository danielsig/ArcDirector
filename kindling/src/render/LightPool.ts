import * as THREE from 'three';

/** Slots the pool grows by: each growth builds every lit shader again, once, in the background when it can. */
const POOL_STEP = 8;
/** Seconds between rankings of who holds the slots. A light coming or going ranks them at once. */
const RANK_EVERY = 0.25;
/** How much more a light holding a slot is worth, so lights of about equal worth do not trade slots back and forth. */
const KEEP = 1.25;

const at = new THREE.Vector3();

/**
 * The scene's point lights, kept at a fixed count of slots: three builds every lit shader for how many point lights
 * the scene has, and builds them all again when that changes. Every point light in the scene is the pool's to show
 * (`userData.wantsSlot = false` asks for none, as a disabled `Light` does): it is visible only while it holds a slot,
 * and the free slots hold dark spare lights far below the world. The nearest to the focus and the brightest hold the
 * slots, ranked a few times a second; the rest wait, unseen, for one to free up. When more lights matter (their reach
 * comes inside the fog) than there are slots, the pool grows in steps of {@link POOL_STEP}, up to its `max`: given a
 * `compile`, it first has three build the larger shaders in the background ({@link build}), and grows once they are
 * built, so no frame waits on them.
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
	/** The size the lights call for, which {@link build} grows to. */
	private _wanted = 0;
	/** Whether larger shaders are being built. */
	private _isBuilding = false;
	private readonly _compile:((scene:THREE.Scene)=>Promise<unknown>) | undefined;

	/** `compile` builds the scene's shaders in the background (`WebGLRenderer.compileAsync`); without it the pool grows at once. */
	constructor(compile?:(scene:THREE.Scene)=>Promise<unknown>) {
		this._compile = compile;
	}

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
	 * Gives this frame's slots: at least `slots` of them, more as lights need them, never more than `max`, with a spare
	 * for each of the `shadows` the lights in them do not cast. `focus` is where the camera looks, `now` the time in
	 * seconds. Call before rendering.
	 */
	public update(scene:THREE.Scene, focus:THREE.Vector3, now:number, { slots, max, shadows }:{ slots:number; max:number; shadows:number }):void {
		const lights = new Set<THREE.PointLight>();
		gather(scene, lights);
		const gone = [...this._slotted].filter((l) => !lights.has(l));
		const joined = [...lights].some((l) => !this._lights.has(l));
		this._lights = lights;
		this._size = Math.min(max, Math.max(this._size, slots));
		if (joined || gone.length > 0 || now >= this._rankAt) {
			this._rankAt = now + RANK_EVERY;
			const needed = this.needed(scene, focus, shadows);
			this._wanted = needed > this._size ? Math.min(max, this._size + Math.ceil((needed - this._size) / POOL_STEP) * POOL_STEP) : this._size;
			if (!this._compile) {
				this._size = this._wanted;
			}
			this.rank(focus, shadows);
		}
		for (const light of gone) {
			light.visible = false;
		}
		this.fillSpares(scene);
	}

	/**
	 * Has `compile` build the shaders for the size the lights call for, in the background, the spares it adds standing in
	 * the scene while it starts; the pool grows to it once they are built. Call after a shadow cache has set this frame's
	 * casting lights, so they are built for the shadows three will count.
	 */
	public build(scene:THREE.Scene):void {
		if (!this._compile || this._wanted <= this._size || this._isBuilding) {
			return;
		}
		const size = this._wanted;
		this._isBuilding = true;
		const stand = Array.from({ length: size - this._size }, () => spareLight(scene));
		const built = this._compile(scene);
		for (const spare of stand) {
			spare.removeFromParent();
			spare.dispose();
		}
		void built.then(() => {
			this._size = Math.max(this._size, size);
			this._isBuilding = false;
		});
	}

	public dispose():void {
		for (const spare of this._spares.splice(0)) {
			spare.removeFromParent();
			spare.dispose();
		}
	}

	/** The slots the lights that matter (their reach comes inside the fog) need, with a spare for each shadow they leave. */
	private needed(scene:THREE.Scene, focus:THREE.Vector3, shadows:number):number {
		const fog = scene.fog instanceof THREE.Fog ? scene.fog.far : Infinity;
		const matter = [...this._lights].filter((light) => light.getWorldPosition(at).distanceTo(focus) - (light.distance || Infinity) < fog);
		return matter.length + Math.max(0, shadows - matter.filter(castsShadow).length);
	}

	/** Gives the slots to the lights worth the most, keeping a free one for each of `shadows` they do not cast. */
	private rank(focus:THREE.Vector3, shadows:number):void {
		const worth = new Map<THREE.PointLight, number>();
		for (const light of this._lights) {
			const d = light.getWorldPosition(at).distanceTo(focus);
			const reach = light.distance || Infinity;
			worth.set(light, light.intensity / (1 + (d / reach) ** 2) * (this._slotted.has(light) ? KEEP : 1));
		}
		const slotted = new Set<THREE.PointLight>();
		let casting = 0;
		for (const light of [...this._lights].sort((a, b) => worth.get(b)! - worth.get(a)!)) {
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

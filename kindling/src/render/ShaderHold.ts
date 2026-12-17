import type * as THREE from 'three';

/** A three program, which says whether the driver has built it; three's typings leave `isReady` out. */
export type BuildingProgram = THREE.WebGLProgram & { isReady():boolean };

/**
 * Keeps whatever comes into the scene with shaders never built hidden while three builds them in the background, so
 * no frame waits on them: a castle shows a moment late, not after a frozen frame. Shaders are a material's as it
 * stands (a change to it, `needsUpdate`, asks for them again) and as what draws it needs them (instanced, skinned or
 * batched). What is drawn with shaders asked for before shows at once, unless they are still building. Call
 * {@link update} before each draw.
 */
export class ShaderHold {
	/** Each material's programs asked for, by {@link shadersKey}: the program three built, if any. */
	private readonly _asked = new WeakMap<THREE.Material, Map<number, BuildingProgram | undefined>>();
	/** Programs asked for that are still building. */
	private readonly _building = new Set<BuildingProgram>();
	/** What is kept hidden, with the programs it waits on. */
	private readonly _held = new Map<THREE.Object3D, BuildingProgram[]>();
	/** Has three build the shaders objects draw with in the scene, all in one go, without waiting on them. */
	private readonly _build:(objects:readonly THREE.Object3D[])=>void;
	/** The program three last built a material's shaders into, if any. */
	private readonly _programOf:(material:THREE.Material)=>BuildingProgram | undefined;

	constructor(build:(objects:readonly THREE.Object3D[])=>void, programOf:(material:THREE.Material)=>BuildingProgram | undefined) {
		this._build = build;
		this._programOf = programOf;
	}

	/** How many things wait hidden on their shaders. */
	public get size():number {
		return this._held.size;
	}

	/** Shows what it held whose shaders are built; asks for the shaders of what shows with new ones, hiding it till they are built. */
	public update(scene:THREE.Object3D):void {
		for (const program of this._building) {
			if (program.isReady()) {
				this._building.delete(program);
			}
		}
		for (const [object, programs] of this._held) {
			if (!programs.some((program) => this._building.has(program))) {
				object.visible = true;
				this._held.delete(object);
			}
		}
		const isBuilding = this._building.size > 0;
		const fresh:THREE.Object3D[] = [];
		// Every frame, over the whole scene: nothing made for what needs nothing.
		scene.traverseVisible((object) => {
			const material = (object as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
			if (material && (Array.isArray(material) ? material.some((one) => this.waits(one, object, isBuilding)) : this.waits(material, object, isBuilding)) && materialsOf(object).length > 0) {
				fresh.push(object);
			}
		});
		const unasked = this.toBuild(fresh);
		if (unasked.length > 0) {
			this._build(unasked);
		}
		for (const object of unasked) {
			for (const material of materialsOf(object)) {
				const program = this._programOf(material);
				const asked = this._asked.get(material) ?? new Map<number, BuildingProgram | undefined>();
				this._asked.set(material, asked.set(shadersKey(material, object), program));
				if (program && !program.isReady()) {
					this._building.add(program);
				}
			}
		}
		for (const object of fresh) {
			const materials = materialsOf(object);
			// Not asked for yet (its material builds another way this frame), it waits a frame for its turn.
			const isUnasked = materials.some((material) => !this._asked.get(material)?.has(shadersKey(material, object)));
			const waiting = materials.flatMap((material) => this._asked.get(material)?.get(shadersKey(material, object)) ?? []).filter((program) => this._building.has(program));
			if (waiting.length > 0 || isUnasked) {
				object.visible = false;
				this._held.set(object, waiting);
			}
		}
	}

	/**
	 * Which of `fresh` to build this frame, all in one build, as each build looks over the whole scene for its lights.
	 * One object serves the rest of those drawn the same way with its materials; a material is built one way a frame, as
	 * three keeps one program a material, so one drawn another way waits for the next.
	 */
	private toBuild(fresh:readonly THREE.Object3D[]):THREE.Object3D[] {
		const ways = new Map<THREE.Material, number>();
		return fresh.filter((object) => {
			const needs = materialsOf(object).filter((material) => !this._asked.get(material)?.has(shadersKey(material, object)));
			if (needs.some((material) => (ways.get(material) ?? shadersKey(material, object)) !== shadersKey(material, object))
				|| needs.every((material) => ways.has(material))) {
				return false;
			}
			for (const material of needs) {
				ways.set(material, shadersKey(material, object));
			}
			return true;
		});
	}

	/** Whether `object` drawn with `material` needs shaders never asked for, or still building. */
	private waits(material:THREE.Material, object:THREE.Object3D, isBuilding:boolean):boolean {
		const asked = this._asked.get(material);
		const key = shadersKey(material, object);
		if (!asked?.has(key)) {
			return true;
		}
		const program = isBuilding ? asked.get(key) : undefined;
		return !!program && this._building.has(program);
	}
}

/** Which shaders `material` draws `object` with: the material as it stands (its `version`), and whether the object is instanced, skinned or batched. */
function shadersKey(material:THREE.Material, object:THREE.Object3D):number {
	const drawn = object as THREE.InstancedMesh & THREE.SkinnedMesh & THREE.BatchedMesh;
	return material.version * 8 + (drawn.isInstancedMesh ? 1 : 0) + (drawn.isSkinnedMesh ? 2 : 0) + (drawn.isBatchedMesh ? 4 : 0);
}

/** The materials `object` is drawn with: a mesh's, a sprite's, points' or a line's. */
function materialsOf(object:THREE.Object3D):THREE.Material[] {
	const drawn = object as THREE.Mesh;
	if (!(drawn.isMesh || (object as THREE.Sprite).isSprite || (object as THREE.Points).isPoints || (object as THREE.Line).isLine) || !drawn.material) {
		return [];
	}
	return Array.isArray(drawn.material) ? drawn.material : [drawn.material];
}

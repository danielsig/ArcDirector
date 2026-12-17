import { Component, MeshRenderer, type GameObject } from '@arc-director/kindling';
import * as THREE from 'three';
import { HurtFlash } from '../engine/components';

/** Blinks per second while hurt, and the two reds it blinks between: [color, glow]. */
const HURT_BLINK = 14;
const HURT_REDS:[number, number][] = [[0xff3020, 0x5a0800], [0xff8a6a, 0x2a0400]];
/** Red copies of each material, one per blink step, shared by every hurt character. */
const hurtMaterials = new Map<THREE.Material, THREE.Material[]>();

function hurtMaterial(base:THREE.Material, step:number):THREE.Material {
	let reds = hurtMaterials.get(base);
	if (!reds) {
		reds = HURT_REDS.map(([color, glow]) => {
			const red = base.clone() as THREE.MeshToonMaterial;
			red.color?.setHex(color);
			red.emissive?.setHex(glow);
			return red;
		});
		hurtMaterials.set(base, reds);
	}
	return reds[step % reds.length]!;
}

/** Blinks a model red while hurt (`step` ≥ 0), or restores its own materials (`step` < 0). */
function paintHurt(root:THREE.Object3D, step:number):void {
	root.traverse((obj) => {
		const mesh = obj as THREE.Mesh;
		if (!mesh.isMesh) {
			return;
		}
		const base = (mesh.userData.baseMaterial ??= mesh.material) as THREE.Material;
		mesh.material = step < 0 ? base : hurtMaterial(base, step);
	});
}

/**
 * What moves a character's body from what it does: a person's clips (`CharacterAnimation`) or a beast's own poses
 * (`WolfAnimation`). Fight verbs and the player's input start a blow through it, whichever the body has, and it blinks
 * the body red while hurt.
 */
export abstract class BodyAnimation extends Component {
	/** Whether the model wears the hurt reds now. */
	private _painted = false;

	/** Starts the move for fight `verb` so it lands `windUp` seconds from now, at `target` where it aims. */
	public abstract strike(verb:string, windUp:number, target?:GameObject):void;

	/** Whether the body is hurt now: it blinks red while it is. */
	protected showHurt():boolean {
		const hurt = this.gameObject.getComponent(HurtFlash)?.active === true;
		const root = this.gameObject.getComponent(MeshRenderer)?.mesh;
		if (root && (hurt || this._painted)) {
			paintHurt(root, hurt ? Math.floor(this.gameObject.world!.time * HURT_BLINK) : -1);
			this._painted = hurt;
		}
		return hurt;
	}
}

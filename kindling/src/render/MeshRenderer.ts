import * as THREE from 'three';
import { Component } from '../core/Component.js';
import { applyShaderFeatures, type ShaderInsert, type ShaderUniforms } from './shader.js';
import { create as createMesh, meshReady } from '../assets/meshes.js';
import { recolorMaterial, releaseRecolor, type RecolorRule } from './recolor.js';

export class MeshRenderer extends Component {
	public static override restsUnseen = true;

	public meshID = 'cube';
	public color:number | undefined;
	public visible = true;
	public shaderInserts:ShaderInsert[] = [];
	public shaderUniforms:ShaderUniforms = {};
	public mesh:THREE.Object3D | undefined;

	private _builtID:string | undefined;
	private _painted:number | undefined = undefined;
	private _recolor:readonly RecolorRule[] = [];
	/** Each recolored mesh's own material, and the copy it wears. */
	private readonly _recolored = new Map<THREE.Mesh, { own:THREE.Material; copy:THREE.Material }>();

	public override update(dt:number):void {
		const uTime = this.shaderUniforms.uTime;
		if (uTime) {
			uTime.value = this.gameObject.world!.time;
		}
		this.syncMesh();
	}

	/** Again after `update`, so a mesh swapped late in the frame, or while paused, shows in this one. */
	public override lateUpdate(dt:number):void {
		this.syncMesh();
	}

	public override onEnable():void {
		if (this.mesh) {
			this.mesh.visible = this.visible;
		}
	}

	public override onDisable():void {
		if (this.mesh) {
			this.mesh.visible = false;
		}
	}

	public override onDestroy():void {
		this.dropMesh();
	}

	/**
	 * Recolors this object's mesh by `rules` ({@link RecolorRule}), now and in every mesh it builds: each material becomes a
	 * copy with its map baked anew ({@link recolorMaterial}), shared by every object with the same mesh and rules. `[]`
	 * gives back the mesh's own materials. A mesh with several materials keeps them.
	 */
	public recolor(rules:readonly RecolorRule[]):void {
		this._recolor = rules;
		if (this.mesh) {
			this.applyRecolor(this.mesh);
		}
	}

	/** Builds the mesh `meshID` names once it is ready, and keeps its visibility and color. */
	protected syncMesh():void {
		if (this._builtID !== this.meshID) {
			this.dropMesh();
		}
		if (!this.mesh) {
			if (!meshReady(this.meshID)) {
				return;
			}
			const inst = createMesh(this.meshID);
			if (!inst) {
				return;
			}
			inst.name = 'Mesh';
			inst.userData.meshID = this.meshID;
			this.applyShaders(inst);
			this.applyRecolor(inst);
			this.gameObject.transform.object3D.add(inst);
			this.mesh = inst;
			this._builtID = this.meshID;
			this._painted = undefined;
		}
		this.mesh.visible = this.enabled && this.visible;
		if (this.color !== this._painted) {
			this.applyColor(this.mesh);
			this._painted = this.color;
		}
	}

	private dropMesh():void {
		this.restoreMaterials();
		this.mesh?.removeFromParent();
		this.mesh = undefined;
		this._builtID = undefined;
		this._painted = undefined;
	}

	private applyRecolor(root:THREE.Object3D):void {
		this.restoreMaterials();
		if (this._recolor.length === 0) {
			return;
		}
		root.traverse((o) => {
			if (!(o instanceof THREE.Mesh) || Array.isArray(o.material)) {
				return;
			}
			const own = o.material as THREE.Material;
			const copy = recolorMaterial(own, this._recolor);
			this._recolored.set(o, { own, copy });
			o.material = copy;
		});
		this._painted = undefined;
	}

	/** Puts each recolored mesh back in its own material, and hands the copies back. */
	private restoreMaterials():void {
		for (const [mesh, { own, copy }] of this._recolored) {
			if (mesh.material === copy) {
				mesh.material = own;
			}
			releaseRecolor(copy);
		}
		this._recolored.clear();
	}

	private applyColor(root:THREE.Object3D):void {
		if (this.color === undefined) {
			return;
		}
		const hex = this.color;
		root.traverse((o) => {
			if (!(o instanceof THREE.Mesh) || o.userData.lockColor === true) {
				return;
			}
			const mats = Array.isArray(o.material) ? o.material : [o.material];
			for (const m of mats) {
				if ('color' in m && m.color instanceof THREE.Color) {
					m.color.setHex(hex);
				}
			}
		});
	}

	private applyShaders(root:THREE.Object3D):void {
		if (this.shaderInserts.length === 0) {
			return;
		}
		root.traverse((o) => {
			if (!(o instanceof THREE.Mesh)) {
				return;
			}
			const mats = Array.isArray(o.material) ? o.material : [o.material];
			for (const m of mats) {
				applyShaderFeatures(m, this.shaderInserts, this.shaderUniforms);
			}
		});
	}
}

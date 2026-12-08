import { MeshRenderer, meshReady, register, type GameObject } from '@arc-director/kindling';
import { isModel } from '../render/character-models';
import { createMesh, meshReady as artReady } from '../items/item-meshes';
import { Order } from './order';

export function bindMesh(meshID:string):void {
	// Built models register themselves with Kindling (`loadCharacterModels`), and things' meshes at boot (`THINGS`).
	if (!meshReady(meshID) && !isModel(meshID)) {
		register(meshID, () => (artReady(meshID) ? createMesh(meshID) : undefined));
	}
}

export class DemoMeshRenderer extends MeshRenderer {
	public static override order = Order.mesh;
	/** Fits each mesh it builds to what its object is now, once built: a draught's level (`showPotion`). */
	public dress:((go:GameObject)=>void) | undefined = undefined;

	protected override syncMesh():void {
		bindMesh(this.meshID);
		const was = this.mesh;
		super.syncMesh();
		if (this.mesh && this.mesh !== was) {
			this.dress?.(this.gameObject);
		}
	}
}

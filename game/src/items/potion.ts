import type * as THREE from 'three';
import type { GameObject } from '@arc-director/kindling';
import { REMAINING, type ItemBehavior } from 'arc-director';
import { Light } from '../engine/components';
import { DemoMeshRenderer } from '../engine/demo-mesh-renderer';
import { POTIONS, ITEM_DEFS } from './defs';
import { fillFlask, fillHeight } from './goods';
import { itemID } from './instance';
import { Item } from './item-components';

/** What a sip takes of a draught's `remaining`: two sips to a flask. */
const SIP = 0.5;

/**
 * At a glow of 1: how bright a draught's liquid shines of itself (emissive intensity), its light (candela), and how far that
 * reaches (m): a faint tint in the glass and a small pool round where it lies.
 */
const GLOW_SHINE = 0.07;
const GLOW_LIGHT = 0.12;
const GLOW_RANGE = 1;

/**
 * What each draught (an item def with `Potion`) does, by the name minds call it (`withItemBehaviors`): used, it is
 * the game's own use of it (`useItem`: healed, spells readied), and a sip of it is gone, so a flask holds two.
 */
export function draughtBehaviors():{ readonly [type:string]:ItemBehavior } {
	return Object.fromEntries(Object.values(ITEM_DEFS).filter((def) => def.components.Potion).map((def) => [itemID(def), {
		effects: { 'use.item': { arc: 'use(item)', consumes: SIP } },
		help: `use: ${POTIONS[def.components.Consumable!.effect]}`,
	}]));
}

/**
 * Shows draught `go`, lying about, as its state is now (`DemoWorld.itemStateNow`): its liquid as high as its
 * `remaining`, glowing as its def's `Potion` says, with a faint light of that color while any is left. Run as its mesh
 * is built (`DemoMeshRenderer.dress`) and as its state changes (`setItemState`); a value that changes over time
 * (`rate`) shows as it was at the last of those.
 */
export function showPotion(go:GameObject):void {
	const item = go.getComponent(Item);
	const potion = item && ITEM_DEFS[item.defID]?.components.Potion;
	const mesh = go.getComponent(DemoMeshRenderer)?.mesh;
	if (!item || !potion || !mesh?.userData.liquid || !go.world) {
		return;
	}
	const left = Number(go.world.itemStateNow(item.defID, item.state)[REMAINING] ?? 1);
	fillFlask(mesh, left);
	const glow = left > 0 ? potion.glowAmount : 0;
	const liquid = (mesh.userData.liquid as THREE.Mesh).material as THREE.MeshToonMaterial;
	liquid.emissive.setHex(potion.glow);
	liquid.emissiveIntensity = GLOW_SHINE * glow;
	const light = go.getComponent(Light) ?? (glow > 0 ? go.addComponent(Light, { color: potion.glow, range: GLOW_RANGE, decay: 2, castShadow: false, offsetY: fillHeight(0.5) }) : undefined);
	if (light) {
		light.enabled = glow > 0;
		light.intensity = GLOW_LIGHT * glow;
	}
}

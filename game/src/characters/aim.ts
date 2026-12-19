import { distanceXZ, type GameObject, type XZ } from '@arc-director/kindling';
import { BoxCollider, HumanBody, Vitals, idOf } from '../engine/components';
import type { DemoWorld } from '../engine/demo-world';
import { Pickupable } from '../items/item-components';
import { USE_RANGE } from '../items/pickup';
import { sensesOf } from '../kit/thing';

/** How far off the line straight ahead someone may stand and still be aimed at along it (m). */
const AIM_WIDTH = 2;

/**
 * The living person `character` aims at along `forward` (flat, unit length) within `range`: the
 * one nearest the line straight ahead, at most {@link AIM_WIDTH} off it. Null when no one is.
 */
export function aimAlong(world:DemoWorld, character:GameObject, forward:XZ, range:number):GameObject | null {
	const p = character.transform.position;
	let best:GameObject | null = null;
	let bestOff = AIM_WIDTH;
	world.forEachNear({ minX: p.x - range, maxX: p.x + range, minZ: p.z - range, maxZ: p.z + range }, (go) => {
		if (go === character || !go.getComponent(HumanBody) || (go.getComponent(Vitals)?.hp ?? 1) <= 0) {
			return;
		}
		const dx = go.transform.position.x - p.x;
		const dz = go.transform.position.z - p.z;
		const off = Math.abs(dx * forward.z - dz * forward.x);
		if (dx * forward.x + dz * forward.z > 0 && Math.hypot(dx, dz) <= range && off < bestOff) {
			best = go;
			bestOff = off;
		}
	});
	return best;
}

/** How far `go` reaches round its middle along the ground: a round thing to its rim (a fountain), else nothing. */
function rimOf(go:GameObject):number {
	const collider = go.getComponent(BoxCollider);
	return collider?.shape === 'cylinder' ? collider.size.x / 2 : 0;
}

/**
 * What `character` aims at near the cursor: a thing or an item, and with a weapon in hand (`armed`) a living person. A
 * round thing is in reach from its rim, and a thing with controls is there to work.
 */
export function aimTarget(world:DemoWorld, character:GameObject, armed = false):GameObject | null {
	const hit = world.groundHit;
	let best:GameObject | null = null;
	let bestScore = Infinity;
	for (const go of world.objects) {
		const near = distanceXZ(character, go) - rimOf(go);
		const human = go.getComponent(HumanBody);
		if (go === character || near > USE_RANGE || (human && (!armed || (go.getComponent(Vitals)?.hp ?? 1) <= 0))) {
			continue;
		}
		// Things that tell minds they can be acted on; the prominent ones win close calls.
		const sensed = sensesOf(go);
		const thing = sensed.some((s) => s.interactable) || world.controlsOn(idOf(go)).length > 0;
		if (!thing && !human && !go.getComponent(Pickupable)) {
			continue;
		}
		const score = (hit ? distanceXZ(go.transform.position, hit) + near * 0.25 : near) - (sensed.some((s) => s.prominent) ? 0.8 : 0);
		if (score < bestScore) {
			bestScore = score;
			best = go;
		}
	}
	if (best && hit) {
		const p = best.transform.position;
		if (distanceXZ(p, hit) - rimOf(best) > 1.8 && distanceXZ(character, best) - rimOf(best) > 1.4) {
			return null;
		}
	}
	return best;
}

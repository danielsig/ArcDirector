import type { Bounds, GameObject } from '@arc-director/kindling';
import { BoxCollider } from '../engine/components';
import type { DemoWorld } from '../engine/demo-world';
import { PROP_FOOTPRINT, propKey } from '../kit/props/dressing-plan';

/** What a thing takes of the ground: a box `w` × `d` in its own frame, or a circle `w` across. */
export interface Footprint {
	w:number;
	d:number;
	round?:boolean;
}

/** How far from the spot asked for a thing may be slid to stand clear, in meters, and the step between tries. */
const REACH = 5;
const STEP = 0.25;
/** Room kept between two things. */
const CLEAR = 0.05;

/** `foot` turned `yaw` as a box on the ground around `x`, `z`. */
function boxAt(foot:Footprint, yaw:number, x:number, z:number):Bounds {
	const [c, s] = [Math.abs(Math.cos(yaw)), Math.abs(Math.sin(yaw))];
	const [hx, hz] = foot.round ? [foot.w / 2, foot.w / 2] : [(foot.w * c + foot.d * s) / 2, (foot.w * s + foot.d * c) / 2];
	return { minX: x - hx, maxX: x + hx, minZ: z - hz, maxZ: z + hz };
}

const overlaps = (a:Bounds, b:Bounds):boolean => a.minX < b.maxX + CLEAR && a.maxX + CLEAR > b.minX && a.minZ < b.maxZ + CLEAR && a.maxZ + CLEAR > b.minZ;

/** The ground things already stand on near `x`, `z`: the plan's props and every solid thing, but `self` (one being moved). */
function takenNear(world:DemoWorld, x:number, z:number, self:GameObject | undefined):Bounds[] {
	const near = (bx:number, bz:number):boolean => Math.abs(bx - x) < REACH + 3 && Math.abs(bz - z) < REACH + 3;
	const selfKey = self?.name;
	const props = world.terrain.plan.props
		.filter((spot) => near(spot.x, spot.z) && PROP_FOOTPRINT[spot.prop] && !selfKey?.endsWith(propKey(spot)))
		.map((spot) => boxAt(PROP_FOOTPRINT[spot.prop]!, spot.yaw, spot.x, spot.z));
	const solids = world.objects
		.filter((go) => go !== self && !go.parent && near(go.transform.position.x, go.transform.position.z))
		.flatMap((go) => {
			const col = go.getComponent(BoxCollider);
			return col?.solid && !col.isTrigger ? [boxAt({ w: col.size.x, d: col.size.z, round: col.shape === 'cylinder' }, 0, go.transform.position.x, go.transform.position.z)] : [];
		});
	return [...props, ...solids];
}

/**
 * The nearest point to `x`, `z` where `foot`, turned `yaw`, stands clear of everything there (`self`, being moved, aside),
 * inside `within` if given, on ground `isOpen` takes; none within a few paces. The library places a thing by what it is
 * put by alone: keeping clear of everything else is the game's.
 */
export function freeSpot(world:DemoWorld, [x, z]:readonly number[], foot:Footprint, yaw:number, isOpen:(x:number, z:number)=>boolean, within?:Bounds, self?:GameObject):number[] | undefined {
	const taken = takenNear(world, x, z, self);
	const fits = (px:number, pz:number):boolean => {
		const box = boxAt(foot, yaw, px, pz);
		const isInside = !within || (box.minX >= within.minX && box.maxX <= within.maxX && box.minZ >= within.minZ && box.maxZ <= within.maxZ);
		return isInside && isOpen(px, pz) && !taken.some((other) => overlaps(box, other));
	};
	for (let r = 0; r <= REACH; r += STEP) {
		const tries = r === 0 ? 1 : Math.ceil((2 * Math.PI * r) / STEP);
		for (let i = 0; i < tries; i++) {
			const [px, pz] = [x + r * Math.cos((2 * Math.PI * i) / tries), z + r * Math.sin((2 * Math.PI * i) / tries)];
			if (fits(px, pz)) {
				return [px, pz];
			}
		}
	}
	return undefined;
}

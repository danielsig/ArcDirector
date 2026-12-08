import { Rigidbody, distanceXZ, inBounds, yawToForward, yawToward, type GameObject, type XZ } from '@arc-director/kindling';
import { findRoute, pointGoal } from 'arc-director';
import { sortBy } from 'arc-director/utils';
import { BoxCollider } from '../engine/components';
import { Door } from '../kit/door/door';
import { Interior } from '../kit/houses/interior';
import { canStand, cellWays, standableNear } from '../world/path';

/** A side of a body, to a wall. */
export type BodySide = 'back' | 'front' | 'left' | 'right';

/** Where a body stands, and the way it faces there. */
export interface BodySpot {
	at:XZ;
	facing:XZ;
}

/** How far from a wall a body stands that leans on it (m): its collider clear of it. */
export const WALL_CLEARANCE = 0.45;
/** How far around it looks for a wall (m), and how far from a cell's middle one is beside it. */
const WALL_SEARCH = 8;
const WALL_BESIDE = 1.1;
/** How high up a thing must reach to be leaned on (m). */
const LEAN_HEIGHT = 1.1;
/** How far off a line may hit and still be of the house it is asked for (m). */
const HOUSE_WALL = 0.6;

const WAYS:readonly XZ[] = [{ x: 1, z: 0 }, { x: -1, z: 0 }, { x: 0, z: 1 }, { x: 0, z: -1 }];
const MIRROR:{ readonly [bodySide in BodySide]:BodySide } = { back: 'back', front: 'front', left: 'right', right: 'left' };

/** The way `side` of a body facing `facing` points. */
export function wayOf(side:BodySide, { x, z }:XZ):XZ {
	return side === 'front' ? { x, z } : side === 'back' ? { x: -x, z: -z } : side === 'right' ? { x: -z, z: x } : { x: z, z: -x };
}

/** Whether `hit` on a line at `at` is of `target`: the thing itself, a part of it, or the walls of the house it is. */
function isOf(target:GameObject, hit:GameObject | 'terrain', at:XZ):boolean {
	const room = target.getComponent(Interior)?.bounds;
	return hit === target || (hit !== 'terrain' && hit.parent === target)
		|| (!!room && inBounds({ minX: room.minX - HOUSE_WALL, maxX: room.maxX + HOUSE_WALL, minZ: room.minZ - HOUSE_WALL, maxZ: room.maxZ + HOUSE_WALL }, at.x, at.z));
}

/**
 * Where `body` can lean with its `side` to a wall, or anything that stands as tall and still: the nearest it can get to,
 * of `target` when given. None, and there is no such wall about.
 */
export function wallSpot(body:GameObject, side:BodySide, target?:GameObject):BodySpot | undefined {
	const world = body.world;
	if (!world) {
		return undefined;
	}
	const room = target?.getComponent(Interior)?.bounds;
	const reach = WALL_SEARCH + (room ? Math.max(room.maxX - room.minX, room.maxZ - room.minZ) / 2 : 0);
	const middle = (target ?? body).transform.position;
	const { tx, tz } = world.terrain.tileCoordAt(middle.x, middle.z);
	const rings = Math.ceil(reach / (world.terrain.tileSize || 1));
	const spots:BodySpot[] = [];
	for (let dx = -rings; dx <= rings; dx++) {
		for (let dz = -rings; dz <= rings; dz++) {
			const cell = { tx: tx + dx, tz: tz + dz };
			const tile = world.terrain.tileAt(cell);
			if (!tile || tile.blocked) {
				continue;
			}
			const c = world.terrain.tileCenter(cell);
			const y = (world.terrain.sample(c.x, c.z)?.worldY ?? 0) + LEAN_HEIGHT;
			for (const way of WAYS) {
				const hit = world.linecast({ x: c.x, y, z: c.z }, { x: c.x + way.x * WALL_BESIDE, y, z: c.z + way.z * WALL_BESIDE }, { filter: (go) => !go.getComponent(Rigidbody) });
				// A door that swings open is nothing to lean on.
				if (hit && (hit.hit === 'terrain' || !hit.hit.getComponent(Door)) && (!target || isOf(target, hit.hit, hit.point))) {
					spots.push({ at: { x: hit.point.x - way.x * WALL_CLEARANCE, z: hit.point.z - way.z * WALL_CLEARANCE }, facing: wayOf(MIRROR[side], way) });
				}
			}
		}
	}
	const p = body.transform.position;
	return sortBy(spots, ({ at }) => distanceXZ(at, p)).find(({ at }) => canStand(world, body, at.x, at.z) && 'points' in findRoute(cellWays(world), body, [p.x, p.z], pointGoal([at.x, at.z])));
}

/** Where `body` does something `gap` meters from the edge of `target`, on its own side of it, facing it; with no target, where it stands. */
export function spotBy(body:GameObject, target:GameObject | undefined, gap:number):BodySpot {
	const p = body.transform.position;
	if (!target || !body.world) {
		return { at: { x: p.x, z: p.z }, facing: yawToForward(body.transform.yaw) };
	}
	const t = target.transform.position;
	const size = target.getComponent(BoxCollider)?.size;
	const off = gap + Math.max(size?.x ?? 0, size?.z ?? 0) / 2;
	const out = yawToForward(yawToward(p.x - t.x, p.z - t.z));
	const at = standableNear(body.world, body, { x: t.x + out.x * off, z: t.z + out.z * off });
	const way = yawToForward(yawToward(t.x - at.x, t.z - at.z));
	return { at, facing: way };
}

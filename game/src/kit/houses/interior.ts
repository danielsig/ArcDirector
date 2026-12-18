import * as THREE from 'three';
import { CameraRig, Component, inBounds, MeshRenderer, type Bounds, type GameObject, type Side, type Vec3 } from '@arc-director/kindling';
import { clamp, maxBy } from 'arc-director/utils';
import { Lock, Named, idOf } from '../../engine/components';
import type { DemoWorld } from '../../engine/demo-world';
import { passageWhereabouts } from '../../world/passages';
import { Door } from '../door/door';
import { isDrowned } from '../land/land';
import type { Sense } from '../thing';
import { WALL_THICKNESS } from '../walls/thin-wall';

/** How high over a house's floor a camera sees over a standing body's head (m). */
const SEES_OVER = 1.6;
/** How far down from level a camera looks into a room (radians, about 25°): over head height, tilted more, the floors above it vanish. */
const LOOKS_DOWN = 0.44;

/** A named building, or a `room`: the walkable box inside it (walls excluded). */
export class Interior extends Component {
	public static override restsUnseen = true;
	public static override saved = ['owner'];
	public bounds:Bounds = { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
	/** Who owns it, by id, or `''` for no one: a house changes hands by this changing (`ownedPlace`), never by hand. */
	public owner = '';
	/** A room of a larger place (a crypt hall), not a building with an outdoors around it. */
	public room = false;
	/** The way a house faces: out of its door. Its front, as what is put against it reads it (`against=[Cottage, back]`). */
	public facing:{ x:number; z:number } | undefined;
	/** A house's wings, each out to its walls' line and under a roof of its own: what of `bounds` is inside it. None: all of it. */
	public wings:Bounds[] = [];
	/** How high its ceiling is over its floor (m): a camera below it sees the ceiling, one above sees through the roof. */
	public ceiling = 0;

	/** A house, or a room, to the minds that see it. A room all under water is gone: nothing marks it on the ground any more. */
	public sense():Sense {
		const terrain = this.gameObject.world?.terrain;
		return { kind: this.room ? 'Room' : 'House', ...this.room && terrain && isDrowned(terrain, this.bounds) ? { isGone: true } : {} };
	}

	/** Whether `x`, `z` is inside. */
	public isInside(x:number, z:number):boolean {
		return inBounds(this.bounds, x, z) && (this.wings.length === 0 || this.wings.some((wing) => inBounds(wing, x, z)));
	}

	/**
	 * How far along the line from `from` to `to` it stays inside its bounds and `under` meters below its ceiling, 0 at
	 * `from` to 1 at `to`: what keeps a camera in the room it looks into, so it never sees the floors over it from inside.
	 */
	public getPartInside(from:Vec3, to:Vec3, under:number):number {
		const { minX, maxX, minZ, maxZ } = this.bounds;
		const top = this.gameObject.transform.position.y + this.ceiling - under;
		// The part of the way from `a` to `b` on one axis before it rises past `hi`; a low side is the same, negated.
		const below = (a:number, b:number, hi:number):number => (b > hi ? clamp((hi - a) / (b - a), 0, 1) : 1);
		return Math.min(below(from.x, to.x, maxX), below(-from.x, -to.x, -minX), below(from.z, to.z, maxZ), below(-from.z, -to.z, -minZ), below(from.y, to.y, top));
	}

	/**
	 * A house's roofs and the floors over its ground floor vanish while the player stands under them and the camera looks
	 * down into the room: from over its ceiling, or from over head height ({@link SEES_OVER}) tilted down past
	 * {@link LOOKS_DOWN}. A camera looking out level keeps them, so the room keeps its ceiling. They still cast their
	 * shadows: only their color and depth go.
	 */
	public override lateUpdate():void {
		const roofs = this.gameObject.getComponent(MeshRenderer)?.mesh?.getObjectsByProperty('name', 'roof') ?? [];
		const world = this.gameObject.world;
		const player = world?.player?.transform.position;
		const camera = world?.findByID('MainCamera');
		const eye = camera?.transform.position.y ?? Infinity;
		const floor = this.gameObject.transform.position.y;
		const looksDown = eye > floor + this.ceiling || (eye > floor + SEES_OVER && (camera?.getComponent(CameraRig)?.pitch ?? 0) > LOOKS_DOWN);
		const under = !!player && looksDown && this.wings.some((wing) => inBounds(wing, player.x, player.z));
		roofs.forEach((roof) => roof.traverse((child) => {
			const mat = child instanceof THREE.Mesh ? child.material : undefined;
			if (!mat || Array.isArray(mat)) {
				return;
			}
			mat.colorWrite = !under;
			mat.depthWrite = !under;
		}));
	}
}

const DOORWAY = 0.7;

const areaOf = ({ minX, maxX, minZ, maxZ }:Bounds):number => (maxX - minX) * (maxZ - minZ);

/** The side of `bounds` that `x`, `z` lies farthest past, and how far: below 0 inside them. */
export function sidePast({ minX, maxX, minZ, maxZ }:Bounds, x:number, z:number):{ side:Side; by:number } {
	const past:{ side:Side; by:number }[] = [{ side: 'north', by: minZ - z }, { side: 'south', by: z - maxZ }, { side: 'east', by: x - maxX }, { side: 'west', by: minX - x }];
	return maxBy(past, (one) => one.by)!;
}

/** Which of its house's walls `x`, `z` is in, as a door or a window is; none elsewhere. */
export function houseWallAt(world:DemoWorld, x:number, z:number):Side | undefined {
	let hit:Side | undefined;
	world.forEachComponent(Interior, ({ bounds, room }) => {
		const { side, by } = sidePast(bounds, x, z);
		hit = !room && by > 0 && by <= WALL_THICKNESS ? side : hit;
	});
	return hit;
}

export function enclosureAt(world:DemoWorld, x:number, z:number):GameObject | undefined {
	let hit:GameObject | undefined;
	world.forEachComponent(Interior, (box, go) => {
		if (box.isInside(x, z) && (!hit || areaOf(box.bounds) < areaOf(hit.getComponent(Interior)!.bounds))) {
			hit = go;
		}
	});
	return hit;
}

export function doorOfBuilding(world:DemoWorld, buildingID:string):GameObject | undefined {
	let hit:GameObject | undefined;
	world.forEachComponent(Door, (door, go) => {
		if (!hit && door.buildingID === buildingID) {
			hit = go;
		}
	});
	return hit;
}

export function buildingOfDoor(doorGo:GameObject):GameObject | undefined {
	const world = doorGo.world;
	const id = doorGo.getComponent(Door)?.buildingID;
	if (!world || !id) {
		return undefined;
	}
	return world.findNamed(id) ?? world.findByID(id);
}

/** +1 if +axis points toward the interior, −1 if the other way, 0 if unknown. */
export function doorInteriorAlong(doorGo:GameObject):number {
	const door = doorGo.getComponent(Door);
	const building = buildingOfDoor(doorGo);
	const box = building?.getComponent(Interior);
	if (!door || !box) {
		return 0;
	}
	const t = doorGo.transform.position;
	const cx = (box.bounds.minX + box.bounds.maxX) * 0.5;
	const cz = (box.bounds.minZ + box.bounds.maxZ) * 0.5;
	const side = door.axis === 'x' ? cx - t.x : cz - t.z;
	if (Math.abs(side) < 1e-4) {
		return 0;
	}
	return side > 0 ? 1 : -1;
}

/** The way out through a door: its front if it has one, else away from the building it opens into. Undefined when it has neither. */
export function doorFront(doorGo:GameObject):{ x:number; z:number } | undefined {
	const door = doorGo.getComponent(Door);
	const inward = door && !door.front ? doorInteriorAlong(doorGo) : 0;
	return inward === 0 ? door?.front : door!.axis === 'x' ? { x: -inward, z: 0 } : { x: 0, z: -inward };
}

export function nearestDoorway(world:DemoWorld, x:number, z:number, range = DOORWAY):GameObject | undefined {
	let best:GameObject | undefined;
	let bestD = range;
	world.forEachComponent(Door, (door, go) => {
		const p = go.transform.position;
		const d = Math.hypot(p.x - x, p.z - z);
		if (d < bestD) {
			bestD = d;
			best = go;
		}
	});
	return best;
}

/** Whether the world has any interior, or with `buildingsOnly`, any building (rooms aside). */
function hasInterior(world:DemoWorld, buildingsOnly = false):boolean {
	let any = false;
	world.forEachComponent(Interior, (box) => {
		any ||= !buildingsOnly || !box.room;
	});
	return any;
}

function doorStatus(doorGo:GameObject):string {
	const lock = doorGo.getComponent(Lock);
	const door = doorGo.getComponent(Door);
	if (door?.open) {
		return 'open';
	}
	if (lock?.locked) {
		return 'shut and locked';
	}
	if (door) {
		return 'shut';
	}
	return 'the doorway';
}

/** English line for a mind's prompt. Empty when the scene has no interiors, and between rooms. */
export function whereabouts(character:GameObject):string {
	const world = character.world;
	if (!world || !hasInterior(world)) {
		return '';
	}
	const p = character.transform.position;
	const inside = enclosureAt(world, p.x, p.z);
	if (inside) {
		const name = idOf(inside);
		if (inside.getComponent(Interior)?.room) {
			return `You are in ${name}.`;
		}
		const door = doorOfBuilding(world, name);
		const way = door ? idOf(door) : 'the door';
		return `You are inside ${name}. You are not outdoors. Do not walk through ${way} unless you mean to leave.`;
	}
	// Between the rooms of a place: which passage, where it leads, and the doors on it.
	const passage = passageWhereabouts(world, p.x, p.z);
	if (passage) {
		return passage;
	}
	const door = nearestDoorway(world, p.x, p.z);
	if (door) {
		const dname = idOf(door);
		const building = door.getComponent(Door)?.buildingID;
		const status = doorStatus(door);
		if (building) {
			return `You are in the ${dname} doorway, not inside ${building} yet. ${dname} is ${status}. Inside is ${building}, not this doorway. The other side is outdoors.`;
		}
		return `You are in the ${dname} doorway. ${dname} is ${status}.`;
	}
	// Between rooms is not outdoors.
	if (!hasInterior(world, true)) {
		return '';
	}
	let near:GameObject | undefined;
	let nearD = 14;
	world.forEachComponent(Interior, (box, go) => {
		if (box.room) {
			return;
		}
		const cx = (box.bounds.minX + box.bounds.maxX) * 0.5;
		const cz = (box.bounds.minZ + box.bounds.maxZ) * 0.5;
		const d = Math.hypot(cx - p.x, cz - p.z);
		if (d < nearD) {
			nearD = d;
			near = go;
		}
	});
	if (near) {
		const name = idOf(near);
		const way = doorOfBuilding(world, name);
		if (way) {
			const doorName = idOf(way);
			return `You are outdoors, outside ${name}. You are not inside ${name}. ${doorName} is ${doorStatus(way)}. Standing at ${doorName} is still outdoors.`;
		}
		return `You are outdoors, outside ${name}. You are not inside ${name}.`;
	}
	return 'You are outdoors.';
}

import { inBounds, NEIGHBORS4, type GameObject } from '@arc-director/kindling';
import { getOrAdd, sortBy } from 'arc-director/utils';
import { Lock, Named, idOf } from '../engine/components';
import { Interior } from '../kit/houses/interior';
import type { DemoWorld } from '../engine/demo-world';
import { CELL_SIZE } from './constants';
import { Door } from '../kit/door/door';

/**
 * A passage: open floor between the rooms of a place (a crypt), every cell of it joined to the next. Where it opens
 * on a room is an end; a door in it, or in its wall, is one of its doors.
 */
type Passage = {
	/** Each of its cells, and its place in {@link steps}. */
	cells:Map<string, number>;
	/** Each room it opens on, and its cells beside that room. */
	ends:Map<string, string[]>;
	/** Doors in it or in its walls, and the cell of it beside each. */
	doors:Map<GameObject, string>;
	/** Steps to each of its cells (by place) from each end's cells and each door's cell: walked once each, when first asked. */
	steps:Map<string, Int32Array>;
};

const key = (tx:number, tz:number):string => `${tx},${tz}`;
const unkey = (k:string):[number, number] => k.split(',').map(Number) as [number, number];

/** The world's passages, by cell; rebuilt when its loaded chunks or their tiles change. */
const built = new WeakMap<DemoWorld, { stamp:string; byCell:Map<string, Passage> }>();

function passages(world:DemoWorld):Map<string, Passage> {
	const stamp = `${world.terrain.revision()}|${[...world.terrain.loaded].map((c) => c.id).join()}`;
	const cached = built.get(world);
	if (cached?.stamp === stamp) {
		return cached.byCell;
	}
	const byCell = new Map<string, Passage>();
	built.set(world, { stamp, byCell });
	const rooms:GameObject[] = [];
	world.forEachComponent(Interior, (box, go) => {
		if (box.room) {
			rooms.push(go);
		}
	});
	const bounds = world.terrain.bounds();
	if (rooms.length === 0 || !bounds) {
		return byCell;
	}
	const roomAt = (tx:number, tz:number):string | undefined => {
		const { x, z } = world.terrain.tileCenter({ tx, tz });
		const room = rooms.find((go) => {
			return inBounds(go.getComponent(Interior)!.bounds, x, z);
		});
		return room && idOf(room);
	};
	const open = (tx:number, tz:number):boolean => {
		const { x, z } = world.terrain.tileCenter({ tx, tz });
		const tile = world.terrain.tileAtWorld(x, z);
		return !!tile && !tile.blocked;
	};
	const doorsAt = new Map<string, GameObject>();
	world.forEachComponent(Door, (door, go) => {
		const { tx, tz } = world.terrain.tileCoordAt(go.transform.position.x, go.transform.position.z);
		doorsAt.set(key(tx, tz), go);
	});
	const lo = world.terrain.tileCoordAt(bounds.minX, bounds.minZ);
	const hi = world.terrain.tileCoordAt(bounds.maxX - CELL_SIZE * 0.5, bounds.maxZ - CELL_SIZE * 0.5);
	for (let tz = lo.tz; tz <= hi.tz; tz++) {
		for (let tx = lo.tx; tx <= hi.tx; tx++) {
			if (byCell.has(key(tx, tz)) || !open(tx, tz) || roomAt(tx, tz)) {
				continue;
			}
			// One passage: every open cell outside the rooms that joins this one.
			const passage:Passage = { cells: new Map(), ends: new Map(), doors: new Map(), steps: new Map() };
			const todo = [key(tx, tz)];
			passage.cells.set(todo[0]!, 0);
			while (todo.length > 0) {
				const at = todo.pop()!;
				byCell.set(at, passage);
				const [cx, cz] = unkey(at);
				const here = doorsAt.get(at);
				if (here) {
					passage.doors.set(here, at);
				}
				for (const [dx, dz] of NEIGHBORS4) {
					const nx = cx + dx;
					const nz = cz + dz;
					const next = key(nx, nz);
					const door = doorsAt.get(next);
					if (door && !passage.doors.has(door)) {
						passage.doors.set(door, at);
					}
					if (!open(nx, nz)) {
						continue;
					}
					const room = roomAt(nx, nz);
					if (room) {
						getOrAdd(passage.ends, room, () => []).push(at);
					}
					else if (!passage.cells.has(next)) {
						passage.cells.set(next, passage.cells.size);
						todo.push(next);
					}
				}
			}
		}
	}
	return byCell;
}

/** Steps (cells) from the nearest of `from` to every cell of `passage`, by its place, walking inside it: walked once, then kept with the passage. */
function stepsFrom(passage:Passage, from:readonly string[]):Int32Array {
	const known = passage.steps.get(from.join(' '));
	if (known) {
		return known;
	}
	const steps = new Int32Array(passage.cells.size).fill(-1);
	from.forEach((cell) => {
		steps[passage.cells.get(cell)!] = 0;
	});
	const todo = [...from];
	for (let i = 0; i < todo.length; i++) {
		const at = todo[i]!;
		const [cx, cz] = unkey(at);
		for (const [dx, dz] of NEIGHBORS4) {
			const next = key(cx + dx, cz + dz);
			const place = passage.cells.get(next);
			if (place !== undefined && steps[place]! < 0) {
				steps[place] = steps[passage.cells.get(at)!]! + 1;
				todo.push(next);
			}
		}
	}
	passage.steps.set(from.join(' '), steps);
	return steps;
}

/** What is said of a door: its name, and whether it stands open, shut, or locked. */
function doorWord(go:GameObject):string {
	const name = idOf(go);
	const state = go.getComponent(Door)?.open ? 'open' : go.getComponent(Lock)?.locked ? 'shut and locked' : 'shut';
	return `${name} (${state})`;
}

/** Meters for a count of cells, as a whole number. */
const meters = (cells:number):number => Math.round(cells * CELL_SIZE);

/** The passage at `x`, `z`, if any: who stands there is in it. */
function passageAt(world:DemoWorld, x:number, z:number):{ passage:Passage; cell:string } | undefined {
	const { tx, tz } = world.terrain.tileCoordAt(x, z);
	const cell = key(tx, tz);
	const passage = passages(world).get(cell);
	return passage && { passage, cell };
}

/**
 * Where someone at `x`, `z` stands in a passage, in words: what it joins, how far each end is along it, and each
 * door in it or its walls with how far along it is. Nothing outside every passage.
 */
export function passageWhereabouts(world:DemoWorld, x:number, z:number):string | undefined {
	const at = passageAt(world, x, z);
	if (!at) {
		return undefined;
	}
	const { passage, cell } = at;
	// Steps from an end or a door to here are steps from here to it.
	const along = (from:readonly string[]):number => stepsFrom(passage, from)[passage.cells.get(cell)!]!;
	const ends = sortBy([...passage.ends].map(([room, cells]) => ({ room, m: meters(along(cells) + 1) })), (end) => end.m);
	const what = ends.length >= 2
		? `the passage between ${ends.map((e) => e.room).join(' and ')}`
		: ends.length === 1 ? `a passage off ${ends[0]!.room}` : 'a passage';
	const lines = [`You are in ${what}, not in a room.`];
	if (ends.length > 0) {
		lines.push(`${ends.map((e) => `${e.room} is ${e.m}m along it`).join('; ')}.`);
	}
	const doors = sortBy([...passage.doors].map(([go, beside]) => ({ go, m: meters(along([beside])) })), (door) => door.m);
	if (doors.length > 0) {
		lines.push(`Doors on it: ${doors.map((d) => `${doorWord(d.go)} ${d.m}m along it`).join('; ')}.`);
	}
	return lines.join(' ');
}

/** The doors of the passage someone at `x`, `z` stands in: always in their sight, however the passage turns. */
export function passageDoors(world:DemoWorld, x:number, z:number):GameObject[] {
	return [...passageAt(world, x, z)?.passage.doors.keys() ?? []];
}

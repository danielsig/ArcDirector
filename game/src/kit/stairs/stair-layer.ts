import type { Flight } from '@arc-director/kindling';
import * as THREE from 'three';
import { getOrAdd } from 'arc-director/utils';
import type { ChunkLayer } from '../../render/build-chunk-mesh';
import { addSlabs, cellSlab, runSlab, type Slab } from '../../render/slabs';
import { stoneStairMat, stoneWallMat } from '../../render/toon';
import { CELL_SIZE, TILE_HEIGHT, WALL_HEIGHT } from '../../world/constants';
import type { Tile } from '../../world/demo-chunk';

/** How far down from the wall tops the rock ceiling over a stairwell reaches. */
const STAIRWELL_CEILING = 0.3;

/**
 * Stairs: each flight of a climbing tile (`flightsAt`) as its steps, solid from the ground line, a flight running along X
 * or Z; a slope (`steps: 0`) as one wedge, any way. Ground the climb sinks below is ground too: a stair from sunken
 * land is solid from its foot. Blocked stairs are a stairwell cut into the rock, out of reach:
 * a ceiling at the wall tops hides where they lead.
 */
export const stairLayer:ChunkLayer = ({ group, chunk, terrain }) => {
	const ox = chunk.worldOriginX();
	const oz = chunk.worldOriginZ();
	/** Steps by the way they climb and whether they cast shadows: each a material and a draw. */
	const flights = new Map<string, { mat:THREE.Material; castShadow:boolean; steps:Slab[] }>();
	const ceilings:Slab[] = [];
	chunk.forEachTile((tile, lx, lz) => {
		if (!tile.climb) {
			return;
		}
		if (tile.blocked) {
			ceilings.push(cellSlab(chunk, lx, lz, WALL_HEIGHT - STAIRWELL_CEILING, WALL_HEIGHT));
		}
		const top = tile.height * TILE_HEIGHT;
		const bottom = climbFoot(tile);
		for (const f of terrain.flightsAt(chunk.tileCoord(lx, lz))) {
			const steps = f.steps ?? tile.climb.steps ?? terrain.steps;
			if (steps === 0) {
				group.add(slope(f, ox + lx * CELL_SIZE, oz + lz * CELL_SIZE, bottom, top, !tile.blocked));
				continue;
			}
			const [dx, dz] = [f.head.x - f.foot.x, f.head.z - f.foot.z];
			const across = (f.width ?? 1) * CELL_SIZE;
			const tread = Math.abs(dz === 0 ? dx : dz) / steps * CELL_SIZE;
			// A stairwell's steps cast no shadow: light coming down them from far off would have each step shade the next.
			const key = `${Math.sign(dx)},${Math.sign(dz)},${tile.blocked}`;
			const flight = getOrAdd(flights, key, () => ({ mat: stoneStairMat({ x: Math.sign(dx), z: Math.sign(dz) }), castShadow: !tile.blocked, steps: [] }));
			for (let i = 0; i < steps; i++) {
				const [from, to] = [f.from ?? 0, f.to ?? 1];
				const h = bottom + (from + (to - from) * (i + 1) / steps) * (top - bottom);
				const u = (i + 0.5) / steps;
				const at = { x: ox + (lx + f.foot.x + dx * u) * CELL_SIZE, z: oz + (lz + f.foot.z + dz * u) * CELL_SIZE };
				flight.steps.push(runSlab(at, dz === 0 ? 'x' : 'z', -tread / 2, tread / 2, Math.min(0, bottom), h, across));
			}
		}
	});
	for (const { mat, castShadow, steps } of flights.values()) {
		addSlabs(group, mat, steps, castShadow);
	}
	addSlabs(group, stoneWallMat(), ceilings, true);
};

/** How high a climbing tile's lowest step starts: its rise below its top. */
export function climbFoot(tile:Tile):number {
	return tile.height * TILE_HEIGHT - (tile.climb?.rise ?? TILE_HEIGHT);
}

/** A smooth flight as a wedge solid from the ground: its side the shape of the rise, pushed out across its width. */
function slope(f:Flight, x0:number, z0:number, bottom:number, top:number, castShadow:boolean):THREE.Mesh {
	const [dx, dz] = [f.head.x - f.foot.x, f.head.z - f.foot.z];
	const [run, width] = [Math.hypot(dx, dz) * CELL_SIZE, (f.width ?? 1) * CELL_SIZE];
	const at = (share:number):number => bottom + share * (top - bottom);
	const base = Math.min(0, bottom);
	const side = new THREE.Shape([new THREE.Vector2(0, base), new THREE.Vector2(run, base), new THREE.Vector2(run, at(f.to ?? 1)), new THREE.Vector2(0, at(f.from ?? 0))]);
	const mesh = new THREE.Mesh(new THREE.ExtrudeGeometry(side, { depth: width, bevelEnabled: false }).translate(0, 0, -width / 2), stoneStairMat({ x: Math.sign(dx), z: Math.sign(dz) }));
	// The shape's X runs from the foot to the head.
	mesh.rotation.y = Math.atan2(-dz, dx);
	mesh.position.set(x0 + f.foot.x * CELL_SIZE, 0, z0 + f.foot.z * CELL_SIZE);
	mesh.castShadow = castShadow;
	mesh.receiveShadow = true;
	return mesh;
}

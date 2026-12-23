import { instanced, type XZ } from '@arc-director/kindling';
import { range } from 'arc-director/utils';
import * as THREE from 'three';
import type { ChunkLayer } from '../../render/build-chunk-mesh';
import { finishYMesh, makeYBuf, pushGround } from '../../render/ground-mesh';
import { addSlabs, type Slab } from '../../render/slabs';
import { dirtMat, plankMat, stoneFloorMat, stoneWallMat } from '../../render/toon';
import { CELL_SIZE, TILE_HEIGHT } from '../../world/constants';
import type { DemoChunk, Tile } from '../../world/demo-chunk';
import type { GlyphTerrain } from '../../world/GlyphTerrain';
import { PLANK_Y, STONE_Y, TERRAIN } from '../../world/terrain-kinds';
import { quad } from '../land/land-mesh';
import { floorRects } from '../walls/thin-wall';

/** Stone paving: open ground floor that is not lawn or sand, water, stairs, boards or cobbles. */
function isFlatStone(tile:Tile):boolean {
	return !tile.blocked && tile.def !== 'stairs' && tile.height <= 0 && !TERRAIN[tile.def].lawn && !TERRAIN[tile.def].water && tile.def !== 'plank' && tile.def !== 'cobble';
}

export const stoneFloorLayer:ChunkLayer = ({ group, terrain, chunk }) => {
	const squares = floorRects(terrain, chunk, isFlatStone).map(({ bounds: b }) => ({ x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2, size: b.maxX - b.minX }));
	instanced(group, new THREE.PlaneGeometry(1, 1), stoneFloorMat(), squares, false, ({ x, z, size }, o) => {
		o.position.set(x, STONE_Y, z);
		o.rotation.set(-Math.PI / 2, 0, 0);
		o.scale.set(size, size, 1);
	});
};

/** Floor raised whole tile heights: open floor that is not stairs or land. Raised land is the landforms'. */
function isRaisedFloor(tile:Tile):boolean {
	return !tile.blocked && tile.def !== 'stairs' && !TERRAIN[tile.def].land && tile.height > 0;
}

/** Floor raised whole tile heights: a stone block per tile, walled at its sides, and under the thin walls round it. */
export const raisedFloorLayer:ChunkLayer = ({ group, terrain, chunk }) => {
	const blocks:Slab[] = floorRects(terrain, chunk, isRaisedFloor).map(({ tile, bounds }) => ({ ...bounds, minY: 0, maxY: tile.height * TILE_HEIGHT }));
	const wall = stoneWallMat();
	const floor = stoneFloorMat();
	addSlabs(group, [wall, wall, floor, floor, wall, wall], blocks, true);
	addSlabs(group, wall, parapets(terrain, chunk), true);
};

/** A parapet's shape, in meters: how thick, how high its wall, how high its merlons, and how many merlons a cell's edge has. */
const PARAPET = { thick: 0.22, low: 0.55, high: 0.95, merlons: 2 } as const;

/**
 * A crenellated stone parapet round raised floor wherever the ground beside it drops more than a level: an edge no one
 * steps down from (a tower's top) looks guarded.
 */
function parapets(terrain:GlyphTerrain, chunk:DemoChunk):Slab[] {
	const out:Slab[] = [];
	for (const { localX, localZ } of chunk.cellsWhere(isRaisedFloor)) {
		const center = chunk.worldCellCenter(localX, localZ);
		const tile = terrain.tileAtWorld(center.x, center.z)!;
		const top = tile.height * TILE_HEIGHT;
		for (const [dx, dz] of SIDES) {
			const beside = terrain.tileAtWorld(center.x + dx * CELL_SIZE, center.z + dz * CELL_SIZE);
			if (beside && beside.height >= tile.height - 1) {
				continue;
			}
			out.push(edgeSlab(center, dx, dz, top, top + PARAPET.low, -0.5, 0.5));
			const width = 1 / (PARAPET.merlons * 2);
			for (const k of range(PARAPET.merlons)) {
				const from = -0.5 + width * (2 * k + 0.5);
				out.push(edgeSlab(center, dx, dz, top + PARAPET.low, top + PARAPET.high, from, from + width));
			}
		}
	}
	return out;
}

/** The four sides of a cell, as steps out of it. */
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

/** A slab along the edge of the cell at `center` on the side `dx`, `dz`, inside it, from `u0` to `u1` of the cell along that edge. */
function edgeSlab(center:XZ, dx:number, dz:number, y0:number, y1:number, u0:number, u1:number):Slab {
	const edge = CELL_SIZE / 2;
	const across = dx + dz > 0 ? { min: edge - PARAPET.thick, max: edge } : { min: -edge, max: PARAPET.thick - edge };
	const along = { min: u0 * CELL_SIZE, max: u1 * CELL_SIZE };
	const [ax, az] = dx !== 0 ? [across, along] : [along, across];
	return { minX: center.x + ax.min, maxX: center.x + ax.max, minY: y0, maxY: y1, minZ: center.z + az.min, maxZ: center.z + az.max };
}

/** Board floors, up to the thin walls round them. */
export const plankFloorLayer:ChunkLayer = ({ group, terrain, chunk, levels }) => {
	const boards = makeYBuf();
	for (const { bounds } of floorRects(terrain, chunk, (tile) => tile.def === 'plank')) {
		pushGround(boards, quad(bounds), PLANK_Y, levels);
	}
	if (boards.v > 0) {
		group.add(finishYMesh(boards, plankMat(), true));
	}
};

/** Cobbled ground, in the roads' stones. */
export const cobbleLayer:ChunkLayer = ({ group, terrain, chunk, levels }) => {
	const stones = makeYBuf();
	for (const { bounds } of floorRects(terrain, chunk, (tile) => tile.def === 'cobble')) {
		pushGround(stones, quad(bounds), STONE_Y, levels);
	}
	if (stones.v > 0) {
		group.add(finishYMesh(stones, dirtMat(), true));
	}
};

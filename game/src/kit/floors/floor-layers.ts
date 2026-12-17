import { instanced } from '@arc-director/kindling';
import * as THREE from 'three';
import type { ChunkLayer } from '../../render/build-chunk-mesh';
import { finishYMesh, makeYBuf, pushGround } from '../../render/ground-mesh';
import { addSlabs, type Slab } from '../../render/slabs';
import { dirtMat, plankMat, stoneFloorMat, stoneWallMat } from '../../render/toon';
import { TILE_HEIGHT } from '../../world/constants';
import type { Tile } from '../../world/demo-chunk';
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
};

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

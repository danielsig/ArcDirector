import type { XZ } from '@arc-director/kindling';
import type { ChunkLayer } from '../../render/build-chunk-mesh';
import { finishYMesh, makeYBuf, pushGround } from '../../render/ground-mesh';
import { dirtMat } from '../../render/toon';
import { CELL_SIZE } from '../../world/constants';
import { quad } from '../land/land-mesh';
import { clipBy, clipToBox, grassOutline, SHORE_STEPS } from '../land/lawn-layer';
import { isRoadGround, ROAD_HALF_WIDTH, ROAD_Y } from './roads';

/**
 * The road over this chunk's lawn: everything within {@link ROAD_HALF_WIDTH} of its center lines, the lines
 * blended so inside corners curve. Outside corners and dead ends come out round. Drawn only on grass and paths,
 * so it stops square at a door or bridge it runs into, and flares into a square; and on the floor of a wall it runs
 * flush to (`ScenePlan.walls`).
 */
export const roadLayer:ChunkLayer = ({ group, terrain, chunk, levels, covers }) => {
	const { roads, roadAt, walls } = terrain.plan;
	if (roads.length === 0) {
		return;
	}
	const ox = chunk.worldOriginX();
	const oz = chunk.worldOriginZ();
	const step = CELL_SIZE / SHORE_STEPS;
	const buf = makeYBuf();
	const polys:XZ[][] = [];
	chunk.forEachTile((tile, lx, lz) => {
		const x0 = ox + lx * CELL_SIZE;
		const z0 = oz + lz * CELL_SIZE;
		const center = { x: x0 + CELL_SIZE / 2, z: z0 + CELL_SIZE / 2 };
		// The field changes no faster than distance does, so a cell whose middle is this far out has none of the road.
		if (!isRoadGround(tile.def) || roadAt(center.x, center.z) < -CELL_SIZE * Math.SQRT1_2) {
			return;
		}
		const inside = (p:XZ):number => roadAt(p.x, p.z);
		const outline = grassOutline(terrain, chunk, lx, lz);
		for (let iz = 0; iz < SHORE_STEPS; iz++) {
			for (let ix = 0; ix < SHORE_STEPS; ix++) {
				const sx = x0 + ix * step;
				const sz = z0 + iz * step;
				const poly = clipBy(clipToBox(outline, sx, sz, sx + step, sz + step), inside);
				if (poly.length >= 3) {
					covers.add(poly, ROAD_Y);
					polys.push(poly);
				}
			}
		}
	});
	for (const rect of walls) {
		if (terrain.chunkAtWorld((rect.minX + rect.maxX) / 2, (rect.minZ + rect.maxZ) / 2) === chunk) {
			covers.add(quad(rect), ROAD_Y);
			polys.push(quad(rect));
		}
	}
	for (const poly of polys) {
		pushGround(buf, poly, ROAD_Y, levels);
	}
	if (buf.v > 0) {
		group.add(finishYMesh(buf, dirtMat(), true));
	}
};

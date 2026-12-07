import { ToonMaterial, type Bounds, type XZ } from '@arc-director/kindling';
import * as THREE from 'three';
import type { ChunkLayer } from '../../render/build-chunk-mesh';
import { addSlabs, runSlab, type Slab } from '../../render/slabs';
import { PALETTE, plankMat, stoneWallMat } from '../../render/toon';
import { CELL_SIZE, TILE_HEIGHT } from '../../world/constants';
import { isFence, straightRun, thinWallBoxes, wallStyle, WINDOW, type WallLook, type WallStyle } from './thin-wall';
import { TERRAIN } from '../../world/terrain-kinds';

/**
 * Window glass. It writes depth, so ink outlines see a flat pane and nothing is inked through it; drawn after
 * every other see-through thing ({@link GLASS_ORDER}), so a flame behind the window still shows.
 */
const glassMat = new ToonMaterial({ color: 0xcfe4ee, transparent: true, opacity: 0.22, side: THREE.DoubleSide, outline: false });
glassMat.userData.shared = true;
const GLASS_ORDER = 10;

/** What each look is drawn in. */
const LOOK_MATS:Record<WallLook, ()=>THREE.Material> = {
	plank: () => plankMat(),
	stone: stoneWallMat,
	picket: () => plankMat(PALETTE.woodLight),
	rail: () => plankMat(PALETTE.woodDark),
};

/** How far apart a picket fence's pickets stand, and how wide each is. */
const PICKET = { step: 0.16, width: 0.08 };

/** A fence along a thin wall's arms: a post in the middle of the cell, two rails out along each arm, and on a picket fence, pickets on the grid. */
function fenceSlabs(c:XZ, arms:Bounds[], { look, thickness: t, height: h }:Required<WallStyle>):Slab[] {
	const out:Slab[] = [{ minX: c.x - t / 2, maxX: c.x + t / 2, minZ: c.z - t / 2, maxZ: c.z + t / 2, minY: 0, maxY: h + 0.05 }];
	const rails = look === 'rail' ? [0.45, 0.85] : [0.3, 0.75];
	for (const arm of arms) {
		const alongX = arm.maxX - arm.minX > arm.maxZ - arm.minZ;
		// A span of the arm, `u0`–`u1` along it, `depth` across its middle line.
		const span = (u0:number, u1:number, depth:number, y0:number, y1:number):Slab => (alongX
			? { minX: u0, maxX: u1, minZ: c.z - depth / 2, maxZ: c.z + depth / 2, minY: y0, maxY: y1 }
			: { minX: c.x - depth / 2, maxX: c.x + depth / 2, minZ: u0, maxZ: u1, minY: y0, maxY: y1 });
		const [a0, a1] = alongX ? [arm.minX, arm.maxX] : [arm.minZ, arm.maxZ];
		out.push(...rails.map((y) => span(a0, a1, look === 'rail' ? t * 0.6 : t, h * y - 0.04, h * y + 0.04)));
		if (look === 'picket') {
			for (let u = Math.ceil(a0 / PICKET.step) * PICKET.step + PICKET.step / 2; u < a1; u += PICKET.step) {
				out.push(span(u - PICKET.width / 2, u + PICKET.width / 2, t / 2, 0, h));
			}
		}
	}
	return out;
}

/**
 * Thin walls, from the same boxes bodies collide with, each in its style's look, thickness and height (a fence's
 * posts, rails and pickets stand within its boxes). A window (in a straight run) is the wall around its
 * opening: jambs, a sill wall below and a header above, a dark frame and muntins in a cross, and glass that
 * casts no shadow, so sun and firelight both come through.
 */
export const thinWallLayer:ChunkLayer = ({ group, terrain, chunk }) => {
	const walls = new Map<WallLook, Slab[]>();
	const wallsOf = (look:WallLook):Slab[] => walls.get(look) ?? walls.set(look, []).get(look)!;
	const frames:Slab[] = [];
	const panes:Slab[] = [];
	const { width, sill, top } = WINDOW;
	const half = CELL_SIZE / 2;
	const w = width / 2;
	const bar = 0.05;
	chunk.forEachTile((tile, lx, lz) => {
		if (!TERRAIN[tile.def].thin) {
			return;
		}
		const style = wallStyle(tile);
		const { thickness, height } = style;
		const c = chunk.worldCellCenter(lx, lz);
		const run = tile.def === 'window' ? straightRun(terrain, chunk.tileCoord(lx, lz)) : undefined;
		// Standing on its tile's ground, raised land included.
		const base = tile.height * TILE_HEIGHT;
		const up = (s:Slab):Slab => ({ ...s, minY: s.minY + base, maxY: s.maxY + base });
		if (!run) {
			const boxes = thinWallBoxes(terrain, chunk.tileCoord(lx, lz));
			wallsOf(style.look).push(...(isFence(style) ? fenceSlabs(c, boxes, style) : boxes.map((b) => ({ ...b, minY: 0, maxY: height }))).map(up));
			return;
		}
		const slab = (u0:number, u1:number, y0:number, y1:number, depth:number):Slab => up(runSlab(c, run, u0, u1, y0, y1, depth));
		wallsOf(style.look).push(
			slab(-half, -w, 0, height, thickness),
			slab(w, half, 0, height, thickness),
			slab(-w, w, 0, sill, thickness),
			slab(-w, w, top, height, thickness),
		);
		const frame = thickness + 0.04;
		frames.push(
			slab(-w, -w + bar, sill, top, frame),
			slab(w - bar, w, sill, top, frame),
			slab(-w - 0.04, w + 0.04, sill - 0.03, sill + bar, frame + 0.06),
			slab(-w, w, top - bar, top, frame),
			// The cross: one upright and one rail, through the middle of the glass.
			slab(-0.018, 0.018, sill, top, 0.04),
			slab(-w, w, (sill + top) / 2 - 0.018, (sill + top) / 2 + 0.018, 0.04),
		);
		panes.push(slab(-w, w, sill, top, 0.01));
	});
	walls.forEach((slabs, look) => addSlabs(group, LOOK_MATS[look](), slabs, true));
	addSlabs(group, plankMat(PALETTE.woodDark), frames, true);
	const glass = addSlabs(group, glassMat, panes, false);
	if (glass) {
		glass.renderOrder = GLASS_ORDER;
	}
};

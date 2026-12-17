import { ToonMaterial, type Bounds, type XZ } from '@arc-director/kindling';
import * as THREE from 'three';
import type { ChunkLayer } from '../../render/build-chunk-mesh';
import { addSlabs, runSlab, type Slab } from '../../render/slabs';
import { PALETTE, plankMat, plasterMat, stoneWallMat } from '../../render/toon';
import { CELL_SIZE, TILE_HEIGHT, WALL_HEIGHT } from '../../world/constants';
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
	halfTimber: plasterMat,
	picket: () => plankMat(PALETTE.woodLight),
	rail: () => plankMat(PALETTE.woodDark),
	palisade: () => plankMat(PALETTE.woodDark),
};

/**
 * The uprights of a fence that has them: how far apart they stand, how wide each is, how much of the fence's thickness
 * it takes, and how much shorter every other one stands, for a ragged top.
 */
const UPRIGHTS:{ [look in WallLook]?:{ step:number; width:number; depth:number; ragged?:number } } = {
	picket: { step: 0.16, width: 0.08, depth: 0.5 },
	palisade: { step: 0.17, width: 0.16, depth: 1, ragged: 0.12 },
};

/** The beams of a framed look over both its faces: a rail at each of these shares of its height, and a post in the middle of each cell. */
const FRAMES:{ [look in WallLook]?:readonly number[] } = {
	halfTimber: [0.025, 0.35, 0.975],
};

/** How far a frame's beams stand out of the wall's faces, and how wide they are. */
const BEAM = { proud: 0.025, width: 0.13 };

/** A framed wall's beams along its arms: rails at `rails` (shares of `h`) and a post at the cell's middle `c`. */
function frameSlabs(c:XZ, arms:Bounds[], h:number, rails:readonly number[]):Slab[] {
	const [p, w] = [BEAM.proud, BEAM.width / 2];
	const out:Slab[] = [{ minX: c.x - w - p, maxX: c.x + w + p, minZ: c.z - w - p, maxZ: c.z + w + p, minY: 0, maxY: h }];
	for (const arm of arms) {
		const alongX = arm.maxX - arm.minX > arm.maxZ - arm.minZ;
		const [ox, oz] = alongX ? [0, p] : [p, 0];
		out.push(...rails.map((y) => ({ minX: arm.minX - ox, maxX: arm.maxX + ox, minZ: arm.minZ - oz, maxZ: arm.maxZ + oz, minY: h * y - w, maxY: h * y + w })));
	}
	return out;
}

/** A fence along a thin wall's arms: a post in the middle of the cell, two rails out along each arm, and its uprights on the grid, if it has any. */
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
		const uprights = UPRIGHTS[look];
		if (uprights) {
			const { step, width, depth, ragged = 0 } = uprights;
			for (let u = Math.ceil(a0 / step) * step + step / 2; u < a1; u += step) {
				const top = Math.round(u / step) % 2 ? h - ragged : h;
				out.push(span(u - width / 2, u + width / 2, t * depth, 0, top));
			}
		}
	}
	return out;
}

/**
 * Thin walls, from the same boxes bodies collide with, each in its style's look, thickness and height (a fence's
 * posts, rails and pickets stand within its boxes). A window (in a straight run) is the wall around its
 * opening: jambs, a sill wall below and a header above, a dark frame and muntins in a cross, and glass that
 * casts no shadow, so sun and firelight both come through. Over a door the wall goes on from its frame's top.
 */
export const thinWallLayer:ChunkLayer = ({ group, terrain, chunk }) => {
	const walls = new Map<WallLook, Slab[]>();
	const wallsOf = (look:WallLook):Slab[] => walls.get(look) ?? walls.set(look, []).get(look)!;
	const frames:Slab[] = [];
	const beams:Slab[] = [];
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
			const rails = FRAMES[style.look];
			beams.push(...(rails ? frameSlabs(c, boxes, height, rails).map(up) : []));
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
	// Over each doorway in a wall taller than its door's frame, which reaches a block wall's top: the wall on up.
	for (const door of chunk.entities.filter((e) => e.def === 'door' || e.def === 'door_flipped')) {
		const run = straightRun(terrain, chunk.tileCoord(door.localX, door.localZ));
		const [ax, az] = run === 'x' ? [1, 0] : [0, 1];
		const wall = [1, -1].map((s) => terrain.tileAt(chunk.tileCoord(door.localX + ax * s, door.localZ + az * s))).find((t) => t && TERRAIN[t.def].thin);
		const style = wallStyle(wall);
		if (!run || !wall || isFence(style) || style.height <= WALL_HEIGHT) {
			continue;
		}
		const base = (chunk.tile(door.localX, door.localZ)?.height ?? 0) * TILE_HEIGHT;
		const slab = (y0:number, y1:number, depth:number):Slab => runSlab(chunk.worldCellCenter(door.localX, door.localZ), run, -half, half, base + y0, base + y1, depth);
		wallsOf(style.look).push(slab(WALL_HEIGHT, style.height, style.thickness));
		const rails = (FRAMES[style.look] ?? []).map((y) => style.height * y).filter((y) => y - BEAM.width / 2 >= WALL_HEIGHT);
		beams.push(...rails.map((y) => slab(y - BEAM.width / 2, y + BEAM.width / 2, style.thickness + BEAM.proud * 2)));
	}
	walls.forEach((slabs, look) => addSlabs(group, LOOK_MATS[look](), slabs, true));
	addSlabs(group, plankMat(PALETTE.woodDark), frames, true);
	addSlabs(group, plankMat(PALETTE.timber), beams, true);
	const glass = addSlabs(group, glassMat, panes, false);
	if (glass) {
		glass.renderOrder = GLASS_ORDER;
	}
};

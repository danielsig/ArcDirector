import { hash, instanced, mergeParts, underInk, type PosedPart } from '@arc-director/kindling';
import * as THREE from 'three';
import { clamp, getOrAdd, groupBy } from 'arc-director/utils';
import type { DemoChunk } from '../../world/demo-chunk';
import type { GlyphTerrain } from '../../world/GlyphTerrain';
import type { ChunkLayer } from '../../render/build-chunk-mesh';
import { propParts } from './prop-meshes';
import { PROP_FOOTPRINT } from './dressing-plan';
import { addTreePatch, distantTreeParts, isTree, treeGrowth, treeKind, treeParts } from '../trees/trees';
import { CELL_SIZE, CHUNK_SIZE, TILE_HEIGHT } from '../../world/constants';

/** One part of a prop or a tree, where it stands in the world. */
interface DressingDraw extends PosedPart {
	mat:THREE.Material;
	castShadow:boolean;
	sx:number;
	sy:number;
	sz:number;
}

/** How far apart in `age` the young trees of one legend glyph grow, so no two match. */
const AGE_SPREAD = 0.2;

/** This chunk's props, every part posed where it stands. */
function propDraws(chunk:DemoChunk, terrain:GlyphTerrain):DressingDraw[] {
	const draws:DressingDraw[] = [];
	for (const spot of terrain.plan.props) {
		if (terrain.chunkAtWorld(spot.x, spot.z) !== chunk) {
			continue;
		}
		const cos = Math.cos(spot.yaw);
		const sin = Math.sin(spot.yaw);
		for (const part of propParts(spot.prop)) {
			// Same turn as the part's rotation (Three.js yaw about +Y).
			const lx = part.x * cos + part.z * sin;
			const lz = -part.x * sin + part.z * cos;
			draws.push({ geo: part.geom, mat: part.mat, castShadow: part.castShadow, x: spot.x + lx, y: spot.y + part.y, z: spot.z + lz, rx: part.rx, ry: spot.yaw + part.ry, rz: part.rz, sx: 1, sy: 1, sz: 1 });
		}
	}
	return draws;
}

/** This chunk's trees, part by part: those drawn alike near and far, and those drawn one way near and another far. */
function treeDraws(chunk:DemoChunk):{ both:DressingDraw[]; near:DressingDraw[]; far:DressingDraw[] } {
	const out = { both: [] as DressingDraw[], near: [] as DressingDraw[], far: [] as DressingDraw[] };
	for (const ent of chunk.entities) {
		if (!isTree(ent.def)) {
			continue;
		}
		const center = chunk.worldCellCenter(ent.localX, ent.localZ);
		const kind = treeKind(ent, center);
		const variant = Math.floor(hash(center.x, center.z, 13) * 8);
		const s = 0.88 + hash(center.x, center.z, 9) * 0.28;
		const age = ent.age === undefined ? 1 : clamp(ent.age + (hash(center.x, center.z, 16) - 0.5) * AGE_SPREAD, 0, 1);
		const growth = treeGrowth(kind, age);
		const pose = {
			x: center.x + (hash(center.x, center.z, 11) - 0.5) * 0.2,
			y: (chunk.tile(ent.localX, ent.localZ)?.height ?? 0) * TILE_HEIGHT,
			z: center.z + (hash(center.x, center.z, 12) - 0.5) * 0.2,
			rx: 0,
			ry: hash(center.x, center.z, 14) * Math.PI * 2,
			rz: 0,
			sx: s * growth.wide,
			sy: s * growth.tall,
			sz: s * growth.wide,
		};
		const near = treeParts(kind, variant, age, ent.felled);
		const far = distantTreeParts(kind, variant, age, ent.felled);
		near.forEach((part, i) => {
			const draw = { ...pose, geo: part.geom, mat: part.mat, castShadow: true };
			if (far[i] === part) {
				out.both.push(draw);
				return;
			}
			out.near.push(draw);
			out.far.push({ ...draw, geo: far[i]!.geom, mat: far[i]!.mat });
		});
	}
	return out;
}

/** Each part of `draws` alike, one instanced mesh in `parent`. */
function instance(parent:THREE.Object3D, draws:readonly DressingDraw[]):void {
	const buckets = groupBy(draws, (draw) => `${draw.geo.uuid}|${draw.mat.uuid}|${draw.castShadow ? 1 : 0}`);
	for (const list of buckets.values()) {
		const first = list[0]!;
		instanced(parent, first.geo, first.mat, list, first.castShadow, (item, o) => {
			// Part tilt first (X, Z), then the yaw (Y): YXZ order.
			o.rotation.set(item.rx ?? 0, item.ry ?? 0, item.rz ?? 0, 'YXZ');
			o.position.set(item.x ?? 0, item.y ?? 0, item.z ?? 0);
			o.scale.set(item.sx, item.sy, item.sz);
		});
	}
}

/** Every part of `draws` of one material, whatever its shape, one merged mesh in `parent`: props stand still, so each material is one draw. */
function merge(parent:THREE.Object3D, draws:readonly DressingDraw[]):void {
	const buckets = groupBy(draws, (draw) => `${draw.mat.uuid}|${draw.castShadow ? 1 : 0}`);
	for (const list of buckets.values()) {
		const mesh = new THREE.Mesh(mergeParts(list), list[0]!.mat);
		mesh.castShadow = list[0]!.castShadow;
		mesh.receiveShadow = true;
		parent.add(mesh);
	}
}

/** How far past its footprint the shade under a prop spreads, and how dark it is in its middle. */
const SHADE = { spread: 1.5, dark: 0.42, lift: 0.012 } as const;
/** Props resting this far above the ground under them (on a table, a shelf) cast no shade on it. */
const ON_THE_GROUND = 0.3;

/** A soft dark spot, darkest in its middle and gone at its edge: the shade under a prop. */
function shadePicture():THREE.DataTexture {
	const size = 32;
	const data = new Uint8Array(size * size * 4);
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			const r = Math.hypot((x + 0.5) / size * 2 - 1, (y + 0.5) / size * 2 - 1);
			data[(y * size + x) * 4 + 3] = Math.round(255 * clamp(1 - r, 0, 1) ** 1.5);
		}
	}
	const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
	texture.magFilter = THREE.LinearFilter;
	texture.minFilter = THREE.LinearFilter;
	texture.needsUpdate = true;
	return texture;
}

/** The shade under every prop: one see-through material, under the ink, written to no depth. */
const shade = (():THREE.MeshBasicMaterial => {
	const mat = new THREE.MeshBasicMaterial({ color: 0x000000, map: shadePicture(), transparent: true, opacity: SHADE.dark, depthWrite: false });
	underInk(mat);
	mat.userData.shared = true;
	return mat;
})();
const shadeGeos = new Map<string, THREE.BufferGeometry>();

/**
 * The ground darkened under each of this chunk's props that stands on it, as the light round it is blocked low down:
 * one quad each, as wide as the prop's footprint and some, all of them one mesh.
 */
function addShade(parent:THREE.Object3D, chunk:DemoChunk, terrain:GlyphTerrain):void {
	const parts:PosedPart[] = [];
	for (const spot of terrain.plan.props) {
		const foot = PROP_FOOTPRINT[spot.prop];
		const ground = foot && terrain.chunkAtWorld(spot.x, spot.z) === chunk ? terrain.sample(spot.x, spot.z)?.worldY : undefined;
		if (ground === undefined || spot.y - ground > ON_THE_GROUND) {
			continue;
		}
		const [w, d] = [foot!.w * SHADE.spread, (foot!.round ? foot!.w : foot!.d) * SHADE.spread];
		const geo = getOrAdd(shadeGeos, `${w}|${d}`, () => new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2));
		parts.push({ geo, x: spot.x, y: spot.y + SHADE.lift, z: spot.z, ry: spot.yaw });
	}
	if (parts.length === 0) {
		return;
	}
	const mesh = new THREE.Mesh(mergeParts(parts), shade);
	mesh.renderOrder = -1;
	parent.add(mesh);
}

/** The chunk's props, one merged mesh per material over one mesh of the shade under them, and its trees, instanced, their crowns finer near the camera than far. */
export const dressingLayer:ChunkLayer = ({ group, terrain, chunk }) => {
	merge(group, propDraws(chunk, terrain));
	addShade(group, chunk, terrain);
	const trees = treeDraws(chunk);
	instance(group, trees.both);
	if (trees.near.length === 0) {
		return;
	}
	const middle = new THREE.Vector3(chunk.worldOriginX() + CHUNK_SIZE * CELL_SIZE / 2, 0, chunk.worldOriginZ() + CHUNK_SIZE * CELL_SIZE / 2);
	addTreePatch(group, middle, (level) => instance(level, trees.near), (level) => instance(level, trees.far));
};

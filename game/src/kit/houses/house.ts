import * as THREE from 'three';
import { ChunkBound, GameObject, inBounds, register, solidMesh } from '@arc-director/kindling';
import { BoxCollider, Named } from '../../engine/components';
import { CELL_SIZE, TILE_HEIGHT } from '../../world/constants';
import { DemoMeshRenderer } from '../../engine/demo-mesh-renderer';
import type { RoofShape, RoofStyle } from '../../world/decode-glyph-chunk';
import { natureReady } from '../../render/nature';
import { plankMat, slateMat, thatchMat, toon } from '../../render/toon';
import { Door } from '../door/door';
import type { Thing } from '../thing';
import type { DemoChunk } from '../../world/demo-chunk';
import type { DemoWorld } from '../../engine/demo-world';
import { findBuildings, type Building } from './buildings';
import { Interior } from './interior';

function planarUV(pts:THREE.Vector3[], uScale:number, vScale:number):number[] {
	const origin = pts[0];
	const uAxis = pts[1].clone().sub(origin);
	const uLen = uAxis.length();
	if (uLen < 1e-6) {
		return pts.flatMap(() => [0, 0]);
	}
	uAxis.multiplyScalar(1 / uLen);
	const rawV = pts[pts.length - 1].clone().sub(origin);
	rawV.addScaledVector(uAxis, -rawV.dot(uAxis));
	const vLen = rawV.length();
	const vAxis = vLen < 1e-6 ? new THREE.Vector3(0, 1, 0) : rawV.multiplyScalar(1 / vLen);
	const uv:number[] = [];
	for (const p of pts) {
		const d = p.clone().sub(origin);
		uv.push(d.dot(uAxis) / uScale, d.dot(vAxis) / vScale);
	}
	return uv;
}

function quadMesh(
	a:THREE.Vector3,
	b:THREE.Vector3,
	c:THREE.Vector3,
	d:THREE.Vector3,
	mat:THREE.Material,
	uScale = 2,
	vScale = 1.5,
):THREE.Mesh {
	const geo = new THREE.BufferGeometry();
	geo.setAttribute('position', new THREE.Float32BufferAttribute([
		a.x, a.y, a.z,
		b.x, b.y, b.z,
		c.x, c.y, c.z,
		d.x, d.y, d.z,
	], 3));
	geo.setAttribute('uv', new THREE.Float32BufferAttribute(planarUV([a, b, c, d], uScale, vScale), 2));
	geo.setIndex([0, 1, 2, 0, 2, 3]);
	geo.computeVertexNormals();
	return solidMesh(geo, mat);
}

function triMesh(
	a:THREE.Vector3,
	b:THREE.Vector3,
	c:THREE.Vector3,
	mat:THREE.Material,
	uScale = 1.2,
	vScale = 1.2,
):THREE.Mesh {
	const geo = new THREE.BufferGeometry();
	geo.setAttribute('position', new THREE.Float32BufferAttribute([
		a.x, a.y, a.z,
		b.x, b.y, b.z,
		c.x, c.y, c.z,
	], 3));
	geo.setAttribute('uv', new THREE.Float32BufferAttribute(planarUV([a, b, c], uScale, vScale), 2));
	geo.setIndex([0, 1, 2]);
	geo.computeVertexNormals();
	return solidMesh(geo, mat);
}

/** How much wider than its wall line a roof is: the gables at its ends stand just outside the wall boards. */
const GABLES_OUT = 0.18;

/** How high a flat roof's parapet stands over its deck, and how thick it is, in meters. */
const PARAPET = { height: 0.35, thickness: 0.16 };

/**
 * A roof over a wall line `halfW` × `halfD` meters from its middle (walls, window and door are tiles), its
 * ridge along `halfW`, its eaves `eaveY` up, thatched or in slate, in one of three shapes: a gable roof's gables stand on the
 * line and it overhangs the rest; a hip roof slopes down on all four sides at the same pitch, overhanging all
 * round; a flat roof is a deck on the wall tops behind a low wooden parapet, open where `isRoofed` (round its middle)
 * says another roof goes on. With `chimney`, a house 5 m wide or
 * more has one.
 */
function createRoofMesh(halfW:number, halfD:number, eaveY:number, style:RoofStyle, shape:RoofShape, chimney:boolean, isRoofed:(x:number, z:number)=>boolean):THREE.Group {
	// Own copies: the roof fades when the player walks under it.
	const wood = plankMat().clone();
	const thatch = style === 'slate' ? slateMat().clone() : thatchMat().clone();
	const g = new THREE.Group();
	const hw = halfW + 0.3;
	const hd = halfD + 0.45;
	// The same pitch on any house; the ridge of a hip roof stops as far short of each end as the eave is from it.
	const ridgeY = shape === 'flat' ? eaveY : eaveY + halfD * 0.5;
	const ridgeX = shape === 'hip' ? Math.max(0, hw - hd) : hw;
	const eave = (x:number, z:number):THREE.Vector3 => new THREE.Vector3(x, eaveY, z);
	const ridge = (x:number):THREE.Vector3 => new THREE.Vector3(x, ridgeY, 0);

	const roof = new THREE.Group();
	roof.name = 'roof';
	if (shape === 'flat') {
		const box = (w:number, h:number, d:number, x:number, y:number, z:number, mat:THREE.Material):THREE.Mesh => {
			const mesh = solidMesh(new THREE.BoxGeometry(w, h, d), mat);
			mesh.position.set(x, y + h / 2, z);
			return mesh;
		};
		// On the wall line itself, which `halfW` passes by half the gables' reach.
		const lineW = halfW - GABLES_OUT / 2;
		const [t, p] = [PARAPET.thickness, PARAPET.height];
		roof.add(box(lineW * 2, 0.1, halfD * 2, 0, eaveY, 0, thatch));
		// A parapet along each side, half a cell at a time, wherever no other wing's roof goes on past it.
		for (const [ox, oz] of [[0, -1], [0, 1], [-1, 0], [1, 0]] as const) {
			const [reach, along] = ox === 0 ? [halfD, lineW] : [lineW, halfD];
			const n = Math.max(1, Math.round((4 * along) / CELL_SIZE));
			const seg = (2 * along) / n;
			const at = (s:number, out:number):[number, number] => (ox === 0 ? [s, oz * out] : [ox * out, s]);
			for (let k = 0, from = 0; k <= n; k++) {
				if (k < n && !isRoofed(...at(-along + (k + 0.5) * seg, reach + t))) {
					continue;
				}
				const [x, z] = at(-along + ((from + k) / 2) * seg, reach);
				const len = (k - from) * seg + t;
				if (k > from) {
					roof.add(box(ox === 0 ? len : t, p, ox === 0 ? t : len, x, eaveY, z, wood));
				}
				from = k + 1;
			}
		}
	}
	else {
		// The slopes front and back, then the ends: a gable roof's wooden gables, or a hip roof's two more slopes.
		roof.add(quadMesh(eave(-hw, hd), eave(hw, hd), ridge(ridgeX), ridge(-ridgeX), thatch, 2, 1.45));
		roof.add(quadMesh(eave(hw, -hd), eave(-hw, -hd), ridge(-ridgeX), ridge(ridgeX), thatch, 2, 1.45));
		const [endX, apexX, end] = shape === 'hip' ? [hw, ridgeX, thatch] : [halfW, halfW, wood];
		roof.add(triMesh(eave(-endX, -hd), eave(-endX, hd), ridge(-apexX), end, 1, 1));
		roof.add(triMesh(eave(endX, hd), eave(endX, -hd), ridge(apexX), end, 1, 1));
	}

	g.add(roof);
	if (!chimney || halfW < 2.5) {
		return g;
	}

	// The chimney receives shadows too, so indoor lights cannot leak through the ceiling.
	const stack = solidMesh(new THREE.BoxGeometry(0.42, 1.05, 0.42), toon(0x5a534c));
	stack.position.set(1.35, (ridgeY + eaveY) * 0.5 + 0.45, -1.05);
	const cap = solidMesh(new THREE.BoxGeometry(0.52, 0.1, 0.52), toon(0x3e3a36));
	cap.position.copy(stack.position);
	cap.position.y += 0.55;
	g.add(stack, cap);

	return g;
}

/** Each house on the chunk: its roofs (one a wing, sized to its wall line), its inside, its name, and its door told whose it is. */
export const house:Thing = {
	defs: ['door', 'door_flipped'],
	spawn: (world, chunk) => findBuildings([chunk]).forEach((b) => spawnHouse(world, chunk, b)),
};

/** What every house's object is called. */
const BUILDING = 'Building';

/**
 * Every house on `chunk` built again to its walls as they now stand, roofs and inside, once walls were drawn or taken
 * away there: each called what `names` calls its door, else what its door's house was called, else after its door, and
 * owned by whoever owned the house of that name.
 */
export function rebuildHouses(world:DemoWorld, chunk:DemoChunk, names:{ readonly [door:string]:string } = {}):void {
	const owners = new Map<string, string>();
	world.objects.filter((go) => go.name === BUILDING && go.getComponent(ChunkBound)?.chunkID === chunk.id).forEach((go) => {
		owners.set(go.getComponent(Named)?.id ?? '', go.getComponent(Interior)?.owner ?? '');
		world.remove(go);
	});
	for (const b of findBuildings([chunk])) {
		const door = b.door.name ?? '';
		const name = names[door] || world.findNamed(door)?.getComponent(Door)?.buildingID || b.name;
		spawnHouse(world, chunk, { ...b, name, owner: owners.get(name) || b.owner });
	}
}

/** House `b` on `chunk`: its roofs, its inside, its name and owner, and its door told whose it is. */
function spawnHouse(world:DemoWorld, chunk:DemoChunk, b:Building):void {
	const name = b.name || `House_${chunk.id}_${b.door.localX}_${b.door.localZ}`;
	const [cx, cz] = [(b.walls.minX + b.walls.maxX) * 0.5, (b.walls.minZ + b.walls.maxZ) * 0.5];
	// Each wing's roof runs its ridge along its longer side (a flat one along X), the gables at its ends; the first wing has the chimney.
	const roofs = b.wings.map((w, i) => {
		const [width, depth] = [w.maxX - w.minX, w.maxZ - w.minZ];
		const isTurned = b.roofShape !== 'flat' && depth > width;
		return { x: (w.minX + w.maxX) * 0.5 - cx, z: (w.minZ + w.maxZ) * 0.5 - cz, isTurned, along: (isTurned ? depth : width) + GABLES_OUT, across: isTurned ? width : depth, chimney: b.chimney && i === 0 };
	});
	const meshID = `roof:${roofs.map((r) => `${r.x},${r.z},${r.along}x${r.across}${r.isTurned ? 'z' : 'x'}${r.chimney ? 'c' : ''}`).join(';')}:${b.wallHeight}:${b.roof}:${b.roofShape}`;
	register(meshID, () => {
		if (!natureReady()) {
			return undefined;
		}
		const g = new THREE.Group();
		for (const r of roofs) {
			const isRoofed = (x:number, z:number):boolean => b.wings.some((w) => inBounds(w, cx + r.x + x, cz + r.z + z));
			const wing = createRoofMesh(r.along / 2, r.across / 2, b.wallHeight, b.roof, b.roofShape, r.chimney, isRoofed);
			wing.position.set(r.x, 0, r.z);
			wing.rotation.y = r.isTurned ? Math.PI / 2 : 0;
			g.add(wing);
		}
		return g;
	});
	const go = new GameObject(name, BUILDING);
	// On the ground its door stands on, raised land included.
	go.transform.localPosition = { x: cx, y: (chunk.tile(b.door.localX, b.door.localZ)?.height ?? 0) * TILE_HEIGHT, z: cz };
	go.addComponent(DemoMeshRenderer, { meshID });
	go.addComponent(BoxCollider, { size: { x: 0.4, y: 1, z: 0.4 }, solid: false, isTrigger: true });
	go.addComponent(Named, { id: name });
	go.addComponent(Interior, { bounds: { ...b.inside }, wings: b.wings.map((w) => ({ ...w })), facing: { x: b.out.dx, z: b.out.dz }, owner: b.owner ?? '' });
	go.addComponent(ChunkBound, { chunkID: chunk.id });
	world.add(go);
	const leaf = b.door.name ? world.findNamed(b.door.name)?.getComponent(Door) : undefined;
	if (leaf) {
		leaf.buildingID = name;
	}
}

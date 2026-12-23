import * as THREE from 'three';
import { ChunkBound, GameObject, inBounds, mergeParts, mergeStill, register, solidMesh } from '@arc-director/kindling';
import { clamp, range } from 'arc-director/utils';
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
import { createDormers, createUpperFloors, facadeMats, UPPER_FLOOR } from './facade';
import { Interior } from './interior';
import { RoomFill } from './RoomFill';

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

/** A wing's top as its house's door legend has it: see {@link createRoofMesh}. */
interface WingTop {
	halfW:number;
	halfD:number;
	wallY:number;
	style:RoofStyle;
	shape:RoofShape;
	floors:number;
	dormers:number;
	chimneys:number;
	/** Where the fireplace under its chimneys stands, from its middle, its ridge along X. */
	flue:{ x:number; z:number };
	/** How far its roof rises per meter in from its eaves. */
	slope:number;
	/** The side of the ridge (+1 or -1 on Z) its house's front is on, where its dormers stand. */
	front:number;
	/** What lights its windows. */
	seed:number;
	isRoofed:(x:number, z:number)=>boolean;
}

/** The beams under a ground floor's ceiling: how wide and deep each is, and how far apart, in meters. */
const BEAM = { width: 0.2, depth: 0.22, apart: 1.3 } as const;

/**
 * A wing's top over a wall line `halfW` × `halfD` meters from its middle (walls, window and door are tiles), its
 * ridge along `halfW`: the floors over its ground floor (`createUpperFloors`) under a board ceiling at `wallY`, then
 * its roof on the top floor, thatched or in slate, in one of three shapes: a gable roof's gables stand on the line
 * and it overhangs the rest; a hip roof slopes down on all four sides at the same pitch, overhanging all round; a flat
 * roof is a deck on the wall tops behind a low wooden parapet, open where `isRoofed` (round its middle) says another
 * roof goes on. A sloped roof holds its dormers on the front's side. One chimney stands over its fireplace; two stand
 * inside its gables. Everything but the chimneys is `roof`, which fades.
 */
function createRoofMesh(top:WingTop):THREE.Group {
	const { style, shape, floors, slope, isRoofed } = top;
	// Own copies: the roof vanishes when the player walks under it.
	const wood = plankMat().clone();
	const thatch = style === 'slate' ? slateMat().clone() : thatchMat().clone();
	const facade = facadeMats();
	const g = new THREE.Group();
	const roof = new THREE.Group();
	roof.name = 'roof';
	g.add(roof);
	const jetty = (floors - 1) * UPPER_FLOOR.jetty;
	const [halfW, halfD] = [top.halfW + jetty, top.halfD + jetty];
	const eaveY = top.wallY + (floors - 1) * UPPER_FLOOR.height;
	if (floors > 1) {
		const lineW = top.halfW - GABLES_OUT / 2;
		roof.add(createUpperFloors(lineW + 0.1, top.halfD + 0.1, top.wallY, floors, top.front, top.seed, facade));
		const ceiling = solidMesh(new THREE.PlaneGeometry(lineW * 2, top.halfD * 2).rotateX(Math.PI / 2), wood, false);
		ceiling.position.y = top.wallY - 0.02;
		roof.add(ceiling);
		// Heavy beams under it, from front wall to back, a little over a meter apart.
		const beams = Math.max(1, Math.round((lineW * 2) / BEAM.apart));
		const beam = new THREE.BoxGeometry(BEAM.width, BEAM.depth, top.halfD * 2);
		roof.add(solidMesh(mergeParts(range(beams).map((i) => ({ geo: beam, x: -lineW + ((i + 0.5) * lineW * 2) / beams, y: top.wallY - 0.02 - BEAM.depth / 2 }))), wood, false));
	}
	const hw = halfW + 0.3;
	const hd = halfD + 0.45;
	// The same pitch all round; the ridge of a hip roof stops as far short of each end as the eave is from it.
	const ridgeY = shape === 'flat' ? eaveY : eaveY + halfD * slope;
	const ridgeX = shape === 'hip' ? Math.max(0, hw - hd) : hw;
	const eave = (x:number, z:number):THREE.Vector3 => new THREE.Vector3(x, eaveY, z);
	const ridge = (x:number):THREE.Vector3 => new THREE.Vector3(x, ridgeY, 0);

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
		// The slopes front and back, then the ends: a gable roof's gables (plastered over upper floors), or a hip roof's two more slopes.
		roof.add(quadMesh(eave(-hw, hd), eave(hw, hd), ridge(ridgeX), ridge(-ridgeX), thatch, 2, 1.45));
		roof.add(quadMesh(eave(hw, -hd), eave(-hw, -hd), ridge(-ridgeX), ridge(ridgeX), thatch, 2, 1.45));
		const [endX, apexX, end] = shape === 'hip' ? [hw, ridgeX, thatch] : [halfW, halfW, floors > 1 ? facade.plaster : wood];
		roof.add(triMesh(eave(-endX, -hd), eave(-endX, hd), ridge(-apexX), end, 1, 1));
		roof.add(triMesh(eave(endX, hd), eave(endX, -hd), ridge(apexX), end, 1, 1));
		const dormers = createDormers(top.dormers, halfW - 1, hd, eaveY, ridgeY - eaveY, top.seed, thatch, facade);
		dormers.scale.z = top.front;
		roof.add(dormers);
	}

	if (top.chimneys === 0) {
		return g;
	}
	// The chimneys receive shadows too, so indoor lights cannot leak through the ceiling. One stands over the fireplace,
	// on the slope on its side, short of the gable; two stand inside the gables, a little over the ridge.
	const spots = top.chimneys === 1
		? [{ x: clamp(top.flue.x, -Math.max(0, halfW - 0.8), Math.max(0, halfW - 0.8)), z: top.flue.z > 0 ? 1.05 : -1.05, top: ridgeY - (ridgeY - eaveY) * 0.5 + 0.975, side: 0.42 }]
		: [-1, 1].map((end) => ({ x: end * Math.max(0.3, halfW - 1.2), z: -0.3 * top.front, top: ridgeY + Math.max(0.35, slope), side: 0.56 }));
	const stone = toon(0x8a8276, { pattern: 'stone', patternScale: 0.18, patternInk: 0.5 });
	for (const spot of spots) {
		const tall = spot.top - (ridgeY + eaveY) * 0.5;
		const stack = solidMesh(new THREE.BoxGeometry(spot.side, tall, spot.side), top.chimneys === 1 ? toon(0x5a534c) : stone);
		stack.position.set(spot.x, spot.top - tall / 2, spot.z);
		const cap = solidMesh(new THREE.BoxGeometry(spot.side + 0.1, 0.1, spot.side + 0.1), toon(0x3e3a36));
		cap.position.set(spot.x, spot.top + 0.025, spot.z);
		g.add(stack, cap);
	}
	return g;
}

/** Each house on the chunk: its roofs (one a wing, sized to its wall line), its inside, its name, and its door told whose it is. */
export const house:Thing = {
	defs: ['door', 'door_flipped'],
	spawn: (world, chunk) => findBuildings([chunk], world.terrain.chunks).forEach((b) => spawnHouse(world, chunk, b)),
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
	for (const b of findBuildings([chunk], world.terrain.chunks)) {
		const door = b.door.name ?? '';
		const name = names[door] || world.findNamed(door)?.getComponent(Door)?.buildingID || b.name;
		spawnHouse(world, chunk, { ...b, name, owner: owners.get(name) || b.owner });
	}
}

/** House `b` on `chunk`: its roofs, its inside, its name and owner, and its door told whose it is. */
function spawnHouse(world:DemoWorld, chunk:DemoChunk, b:Building):void {
	const name = b.name || `House_${chunk.id}_${b.door.localX}_${b.door.localZ}`;
	const [cx, cz] = [(b.walls.minX + b.walls.maxX) * 0.5, (b.walls.minZ + b.walls.maxZ) * 0.5];
	// Each wing's roof runs its ridge along its longer side (a flat one along X), the gables at its ends; the wing over the
	// fireplace has the chimneys. Its front is the side of the ridge the door faces, turned with it.
	const { fireplace } = b;
	const hearthWing = fireplace ? b.wings.findIndex((w) => inBounds(w, fireplace.x, fireplace.z)) : -1;
	const roofs = b.wings.map((w, i) => {
		const [width, depth] = [w.maxX - w.minX, w.maxZ - w.minZ];
		const [x, z] = [(w.minX + w.maxX) * 0.5 - cx, (w.minZ + w.maxZ) * 0.5 - cz];
		const isTurned = b.roofShape !== 'flat' && depth > width;
		const front = (isTurned ? b.out.dx : b.out.dz) || 1;
		// The fireplace from the wing's middle, turned with its roof.
		const [fx, fz] = fireplace ? [fireplace.x - cx - x, fireplace.z - cz - z] : [0, 0];
		const flue = isTurned ? { x: -fz, z: fx } : { x: fx, z: fz };
		return { x, z, isTurned, front, along: (isTurned ? depth : width) + GABLES_OUT, across: isTurned ? width : depth, chimneys: i === hearthWing ? b.chimneys : 0, flue };
	});
	const seed = b.out.x * 13 + b.out.z;
	const meshID = `roof:${roofs.map((r) => `${r.x},${r.z},${r.along}x${r.across}${r.isTurned ? 'z' : 'x'}${r.front}c${r.chimneys}${r.chimneys ? `@${r.flue.x},${r.flue.z}` : ''}`).join(';')}:${b.wallHeight}:${b.roof}:${b.roofShape}:${b.floors}:${b.dormers}:${b.pitch}:${b.floors > 1 ? seed : ''}`;
	register(meshID, () => {
		if (!natureReady()) {
			return undefined;
		}
		const g = new THREE.Group();
		for (const r of roofs) {
			const isRoofed = (x:number, z:number):boolean => b.wings.some((w) => inBounds(w, cx + r.x + x, cz + r.z + z));
			const { floors, dormers, roof: style, roofShape: shape } = b;
			const wing = createRoofMesh({ halfW: r.along / 2, halfD: r.across / 2, wallY: b.wallHeight, style, shape, floors, dormers, chimneys: r.chimneys, flue: r.flue, slope: Math.tan((b.pitch * Math.PI) / 180), front: r.front, seed, isRoofed });
			wing.position.set(r.x, 0, r.z);
			wing.rotation.y = r.isTurned ? Math.PI / 2 : 0;
			g.add(wing);
		}
		return mergeStill(g);
	});
	const go = new GameObject(name, BUILDING);
	// On the ground its door stands on, raised land included.
	go.transform.localPosition = { x: cx, y: (chunk.tile(b.door.localX, b.door.localZ)?.height ?? 0) * TILE_HEIGHT, z: cz };
	go.addComponent(DemoMeshRenderer, { meshID });
	go.addComponent(BoxCollider, { size: { x: 0.4, y: 1, z: 0.4 }, solid: false, isTrigger: true });
	go.addComponent(Named, { id: name });
	go.addComponent(Interior, { bounds: { ...b.inside }, wings: b.wings.map((w) => ({ ...w })), facing: { x: b.out.dx, z: b.out.dz }, owner: b.owner ?? '', ceiling: b.wallHeight });
	go.addComponent(ChunkBound, { chunkID: chunk.id });
	RoomFill.addTo(go);
	world.add(go);
	const leaf = b.door.name ? world.findNamed(b.door.name)?.getComponent(Door) : undefined;
	if (leaf) {
		leaf.buildingID = name;
	}
}

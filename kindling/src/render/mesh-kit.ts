import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { clamp } from '../core/math.js';
import { PATTERN_FRAME } from './ToonMaterial.js';

/**
 * Mesh-kit primitives for toon props, and `instanced` to draw many of one. The host picks materials. Profiles and
 * paths are in meters, Y up.
 */

export type ProfilePoint = { r:number; y:number };
export type PathPoint = { x:number; y:number; z:number };

/** Surface of revolution around Y. `profile` runs from bottom to top. */
export function lathe(profile:ProfilePoint[], segments = 10):THREE.BufferGeometry {
	const pts = profile.map((p) => new THREE.Vector2(Math.max(p.r, 1e-4), p.y));
	return new THREE.LatheGeometry(pts, Math.max(3, segments));
}

/** Box with rounded vertical edges, sitting on Y = 0. Width is X, depth is Z. */
export function bevelBox(width:number, height:number, depth:number, bevel:number):THREE.BufferGeometry {
	const hw = width * 0.5;
	const hd = depth * 0.5;
	const b = Math.min(Math.max(bevel, 0), hw - 1e-4, hd - 1e-4);
	const shape = new THREE.Shape();
	shape.moveTo(-hw + b, -hd);
	shape.lineTo(hw - b, -hd);
	shape.absarc(hw - b, -hd + b, b, -Math.PI / 2, 0, false);
	shape.lineTo(hw, hd - b);
	shape.absarc(hw - b, hd - b, b, 0, Math.PI / 2, false);
	shape.lineTo(-hw + b, hd);
	shape.absarc(-hw + b, hd - b, b, Math.PI / 2, Math.PI, false);
	shape.lineTo(-hw, -hd + b);
	shape.absarc(-hw + b, -hd + b, b, Math.PI, Math.PI * 1.5, false);
	const geo = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false, curveSegments: 2 });
	geo.rotateX(-Math.PI / 2);
	return geo;
}

class Polyline extends THREE.Curve<THREE.Vector3> {
	constructor(private readonly _pts:THREE.Vector3[]) {
		super();
	}

	public override getPoint(t:number):THREE.Vector3 {
		const n = this._pts.length - 1;
		if (n <= 0) {
			return this._pts[0]?.clone() ?? new THREE.Vector3();
		}
		const f = clamp(t, 0, 1) * n;
		const i = Math.min(n - 1, Math.floor(f));
		return this._pts[i]!.clone().lerp(this._pts[i + 1]!, f - i);
	}
}

/** Round tube along a polyline. */
export function tube(points:PathPoint[], radius:number, radialSegments = 5):THREE.BufferGeometry {
	const pts = points.map((p) => new THREE.Vector3(p.x, p.y, p.z));
	if (pts.length < 2) {
		pts.push(new THREE.Vector3(0, radius, 0));
	}
	const curve = new Polyline(pts);
	const segs = Math.max(1, pts.length - 1);
	return new THREE.TubeGeometry(curve, segs, radius, Math.max(3, radialSegments), false);
}

/** Ellipsoid centered on the origin. */
export function blob(rx:number, ry:number, rz:number, widthSegments = 8, heightSegments = 6):THREE.BufferGeometry {
	const geo = new THREE.SphereGeometry(1, Math.max(3, widthSegments), Math.max(2, heightSegments));
	geo.scale(rx, ry, rz);
	return geo;
}

/**
 * Flat strip along a polyline, width across the XZ side (Y is up).
 * Double-sided materials show both faces.
 */
export function ribbon(points:PathPoint[], width:number):THREE.BufferGeometry {
	const pos:number[] = [];
	const idx:number[] = [];
	const up = new THREE.Vector3(0, 1, 0);
	const side = new THREE.Vector3();
	const tan = new THREE.Vector3();
	for (let i = 0; i < points.length; i++) {
		const p = points[i]!;
		const prev = points[Math.max(0, i - 1)]!;
		const next = points[Math.min(points.length - 1, i + 1)]!;
		tan.set(next.x - prev.x, next.y - prev.y, next.z - prev.z);
		if (tan.lengthSq() < 1e-8) {
			tan.set(0, 0, 1);
		}
		tan.normalize();
		side.crossVectors(tan, up);
		if (side.lengthSq() < 1e-8) {
			side.set(1, 0, 0);
		}
		side.normalize().multiplyScalar(width * 0.5);
		pos.push(p.x + side.x, p.y + side.y, p.z + side.z, p.x - side.x, p.y - side.y, p.z - side.z);
	}
	for (let i = 0; i < points.length - 1; i++) {
		const a = i * 2;
		idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
	}
	const geo = new THREE.BufferGeometry();
	geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
	geo.setIndex(idx);
	geo.computeVertexNormals();
	return geo;
}

/** A geometry posed in a shared frame: tilt (X, Z) first, then yaw (Y), then move. */
export type PosedPart = {
	geo:THREE.BufferGeometry;
	x?:number;
	y?:number;
	z?:number;
	rx?:number;
	ry?:number;
	rz?:number;
};

/**
 * Merge posed parts into one geometry, so a static assembly is one draw. Keeps position and normal, and color,
 * uv and each part's own frame ({@link keepPatternFrame}) each when every part has it. Sources are left untouched.
 */
export function mergeParts(parts:PosedPart[]):THREE.BufferGeometry {
	const e = new THREE.Euler();
	return mergePosed(parts.map((p) => ({
		geo: p.geo,
		matrix: new THREE.Matrix4().makeRotationFromEuler(e.set(p.rx ?? 0, p.ry ?? 0, p.rz ?? 0, 'YXZ')).setPosition(p.x ?? 0, p.y ?? 0, p.z ?? 0),
	})));
}

/** Copies of `parts`, each moved by its matrix, as one geometry: position and normal, and color, uv and pattern frame each when every part has it. */
function mergePosed(parts:readonly { geo:THREE.BufferGeometry; matrix:THREE.Matrix4 }[]):THREE.BufferGeometry {
	const kept = new Set(['position', 'normal', ...['color', 'uv', PATTERN_FRAME].filter((name) => parts.every((p) => p.geo.getAttribute(name)))]);
	const posed = parts.map((p) => {
		const g = p.geo.index ? p.geo.toNonIndexed() : p.geo.clone();
		for (const name of Object.keys(g.attributes)) {
			if (!kept.has(name)) {
				g.deleteAttribute(name);
			}
		}
		if (!g.getAttribute('normal')) {
			g.computeVertexNormals();
		}
		g.applyMatrix4(p.matrix);
		return g;
	});
	const out = mergeGeometries(posed);
	for (const g of posed) {
		g.dispose();
	}
	if (!out) {
		throw new Error('mesh-kit: parts to merge have mismatched attributes');
	}
	out.computeBoundingSphere();
	return out;
}

/**
 * Merges the meshes under `root` that hold still against one another into one mesh per material, so a still assembly
 * of many pieces costs a few draws. Code moves, hides and finds only named nodes, so each named node (and `root`)
 * keeps merged meshes of its own, posed against it. A mesh stays as it is when it is named, has children, is hidden,
 * instanced or skinned, mirrored, or has several materials, a see-through one, morphs, a draw order, no frustum
 * culling, its own depth material or anything in `userData`. Merged meshes keep position and normal, and color and uv where every
 * piece has them. Returns `root`.
 */
export function mergeStill<T extends THREE.Object3D>(root:T):T {
	root.updateMatrixWorld(true);
	const groups = new Map<string, { handle:THREE.Object3D; meshes:THREE.Mesh[]; parts:{ geo:THREE.BufferGeometry; matrix:THREE.Matrix4 }[] }>();
	root.traverse((node) => {
		const mesh = node as THREE.Mesh;
		if (node === root || !isStillPiece(mesh)) {
			return;
		}
		let handle = mesh.parent!;
		while (handle !== root && !handle.name) {
			handle = handle.parent!;
		}
		const matrix = handle.matrixWorld.clone().invert().multiply(mesh.matrixWorld);
		// A mirrored piece would be merged inside out.
		if (matrix.determinant() <= 0) {
			return;
		}
		const material = mesh.material as THREE.Material;
		const key = `${handle.uuid}|${material.uuid}|${mesh.castShadow}|${mesh.receiveShadow}|${Object.keys(mesh.geometry.attributes).sort().join()}`;
		const group = groups.get(key) ?? { handle, meshes: [], parts: [] };
		group.meshes.push(mesh);
		group.parts.push({ geo: mesh.geometry, matrix });
		groups.set(key, group);
	});
	for (const { handle, meshes, parts } of groups.values()) {
		if (meshes.length < 2) {
			continue;
		}
		const merged = new THREE.Mesh(mergePosed(parts), meshes[0]!.material);
		merged.castShadow = meshes[0]!.castShadow;
		merged.receiveShadow = meshes[0]!.receiveShadow;
		meshes.forEach((m) => m.removeFromParent());
		handle.add(merged);
	}
	return root;
}

/** A mesh {@link mergeStill} may merge. */
function isStillPiece(mesh:THREE.Mesh):boolean {
	const material = mesh.material as THREE.Material | THREE.Material[];
	return mesh.isMesh
		&& !(mesh as THREE.InstancedMesh).isInstancedMesh
		&& !(mesh as THREE.SkinnedMesh).isSkinnedMesh
		&& !mesh.name
		&& mesh.visible
		&& mesh.children.length === 0
		&& !Array.isArray(material)
		&& !material.transparent
		&& mesh.renderOrder === 0
		&& mesh.frustumCulled
		&& !mesh.morphTargetInfluences
		&& !mesh.customDepthMaterial
		&& !mesh.customDistanceMaterial
		&& Object.keys(mesh.userData).length === 0;
}

/** A mesh that receives shadows, and casts them unless `cast` is false. */
export function solidMesh(geo:THREE.BufferGeometry, mat:THREE.Material | THREE.Material[], cast = true):THREE.Mesh {
	const mesh = new THREE.Mesh(geo, mat);
	mesh.castShadow = cast;
	mesh.receiveShadow = true;
	return mesh;
}

const pose = new THREE.Object3D();

/**
 * One instanced mesh in `parent` drawing `geom` once per item, each posed by `place` on an object reset to identity
 * (rotation order XYZ); none for no items. It receives shadows, and casts them when `castShadow`.
 */
export function instanced<T>(
	parent:THREE.Object3D,
	geom:THREE.BufferGeometry,
	mat:THREE.Material | THREE.Material[],
	items:readonly T[],
	castShadow:boolean,
	place:(item:T, pose:THREE.Object3D)=>void,
):THREE.InstancedMesh | undefined {
	if (items.length === 0) {
		return undefined;
	}
	const mesh = new THREE.InstancedMesh(geom, mat, items.length);
	mesh.castShadow = castShadow;
	mesh.receiveShadow = true;
	items.forEach((item, i) => {
		pose.position.set(0, 0, 0);
		pose.rotation.set(0, 0, 0, 'XYZ');
		pose.scale.set(1, 1, 1);
		place(item, pose);
		pose.updateMatrix();
		mesh.setMatrixAt(i, pose.matrix);
	});
	mesh.instanceMatrix.needsUpdate = true;
	mesh.computeBoundingSphere();
	parent.add(mesh);
	return mesh;
}

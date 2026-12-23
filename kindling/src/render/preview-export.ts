import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import type { Bounds } from '../core/bounds.js';
import type { Vec3 } from '../core/Transform.js';
import type { World } from '../core/World.js';
import { CameraRig } from './CameraRig.js';
import { previewRecipe } from './preview-material.js';
import type { polygonCookie } from './Light.js';
import type { RendererLook } from './Renderer.js';

/** How a scene preview's camera circles: round `pivot`, `distance` away and `pitch` down, from `yaw` on, `speed` radians a second. */
export interface PreviewOrbit {
	pivot:Vec3;
	yaw:number;
	pitch:number;
	distance:number;
	speed:number;
	fov:number;
	near:number;
	far:number;
}

/**
 * How something moves by itself in a scene preview, kept on its object as `userData.animate`: the `kind` names the
 * host's animator that moves it ({@link ScenePreview.animators}), with that animator's own settings beside it.
 */
export interface PreviewAnimation {
	kind:string;
	[setting:string]:unknown;
}

/** A lamp of a scene preview, where it stands in the world. A spot shines `toward` a point. */
export interface PreviewLight {
	kind:'point' | 'spot';
	at:Vec3;
	toward?:Vec3;
	color:number;
	intensity:number;
	range:number;
	decay:number;
	castShadow:boolean;
	/** Meters from the lamp its shadow starts, skipping its own lamp or what it shines through. */
	shadowNear:number;
	angle?:number;
	penumbra?:number;
	/** A spot's cookie, as the corners of its {@link polygonCookie}. */
	cookie?:{ x:number; y:number }[];
}

/**
 * What a scene preview shows besides its models: the look it was lit with, its lamps and its camera's orbit, and the
 * names of its model files (`layers` in the world, `backdrop` in the renderer's backdrop).
 */
export interface PreviewSetup {
	look:RendererLook;
	/** How bright every light but the sun is (`World.lightLevel`). */
	lightLevel:number;
	isClearOfFog:boolean;
	/** The XZ box the sun's shadow covers (`Renderer.sunArea`), if one was set. */
	sunArea?:Bounds;
	orbit:PreviewOrbit;
	lights:PreviewLight[];
	layers:string[];
	backdrop?:string;
	/** Shots of the scene from where the camera stands still (`speed` 0), such as a menu card's picture. */
	stills:PreviewOrbit[];
}

/** A scene preview's files by name: its {@link PreviewSetup} as JSON and its GLB models. */
export interface PreviewExport {
	setup:PreviewSetup;
	files:{ [name:string]:ArrayBuffer };
}

/** The setup's file name, beside the models. */
export const PREVIEW_SETUP = 'preview.json';

const sphere = new THREE.Sphere();
const at = new THREE.Vector3();
const forward = new THREE.Vector3();
const instance = new THREE.Matrix4();
/** What a sprite is written as: a square a unit across, standing in the sprite's place. */
const SPRITE_SQUARE = new THREE.PlaneGeometry(1, 1);

/** Poses of the camera round its orbit that what it could show is looked for from: one every 5 degrees. */
const ORBIT_POSES = 72;
/**
 * Meters past the edge of the view a shadow caster is kept within: what stands just out of sight still shades what is
 * in it.
 */
const SHADOW_MARGIN = 8;

/**
 * What the camera sees as it circles, and from the stills' poses: its views at {@link ORBIT_POSES} poses round each
 * orbit (one for an orbit standing still), and where it stands at each.
 */
class OrbitView {
	private readonly _eyes:THREE.Vector3[] = [];
	private readonly _views:THREE.Frustum[] = [];
	private readonly _grown = new THREE.Sphere();

	/** Each of `orbits` seen through a lens `aspect` wide over high. */
	constructor(orbits:readonly PreviewOrbit[], aspect:number) {
		for (const orbit of orbits) {
			this.look(orbit, aspect);
		}
	}

	private look(orbit:PreviewOrbit, aspect:number):void {
		const lens = new THREE.PerspectiveCamera(orbit.fov, aspect, orbit.near, orbit.far);
		const behind = orbit.distance * Math.cos(orbit.pitch);
		const poses = orbit.speed === 0 ? 1 : ORBIT_POSES;
		for (let i = 0; i < poses; i++) {
			const yaw = orbit.yaw + i * 2 * Math.PI / poses;
			lens.position.set(orbit.pivot.x + Math.sin(yaw) * behind, orbit.pivot.y + orbit.distance * Math.sin(orbit.pitch), orbit.pivot.z + Math.cos(yaw) * behind);
			lens.rotation.set(-orbit.pitch, yaw, 0, 'YXZ');
			lens.updateMatrixWorld(true);
			this._eyes.push(lens.position.clone());
			this._views.push(new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(lens.projectionMatrix, lens.matrixWorldInverse)));
		}
	}

	/** Whether any pose sees `bounds` (world), grown by `margin` m. */
	public sees(bounds:THREE.Sphere, margin:number):boolean {
		const grown = this._grown.copy(bounds);
		grown.radius += margin;
		return this._views.some((view) => view.intersectsSphere(grown));
	}

	/** Meters from the nearest pose to `bounds` (world), 0 for bounds round a pose. */
	public nearest(bounds:THREE.Sphere):number {
		return Math.max(0, Math.min(...this._eyes.map((eye) => eye.distanceTo(bounds.center))) - bounds.radius);
	}

	/** The level of `lod` it draws where the orbit comes nearest it, as three picks one by distance. */
	public levelOf(lod:THREE.LOD):THREE.Object3D | undefined {
		const at = lod.getWorldPosition(new THREE.Vector3());
		const nearest = Math.min(...this._eyes.map((eye) => eye.distanceTo(at)));
		const levels = lod.levels.filter((level) => nearest >= level.distance);
		return (levels.at(-1) ?? lod.levels[0])?.object;
	}
}

/** `geometry`'s attributes but skinning and morphs, sharing their data, so a model writes each once. */
function bareGeometry(geometry:THREE.BufferGeometry, cache:Map<THREE.BufferGeometry, THREE.BufferGeometry>):THREE.BufferGeometry {
	let bare = cache.get(geometry);
	if (!bare) {
		bare = new THREE.BufferGeometry();
		for (const [name, attribute] of Object.entries(geometry.attributes)) {
			if (name !== 'skinIndex' && name !== 'skinWeight') {
				bare.setAttribute(name, attribute);
			}
		}
		bare.setIndex(geometry.index);
		for (const group of geometry.groups) {
			bare.addGroup(group.start, group.count, group.materialIndex);
		}
		cache.set(geometry, bare);
	}
	return bare;
}

/** A skinned mesh as it stands posed now, in world space: its vertices and normals moved by its bones, with no skin. */
function bakePose(mesh:THREE.SkinnedMesh):THREE.BufferGeometry {
	const source = mesh.geometry;
	const baked = bareGeometry(source, new Map());
	const position = source.getAttribute('position');
	const normal = source.getAttribute('normal');
	const index = source.getAttribute('skinIndex');
	const weight = source.getAttribute('skinWeight');
	const points = new Float32Array(position.count * 3);
	const normals = new Float32Array(position.count * 3);
	const bones = mesh.skeleton.boneMatrices!;
	const skin = new THREE.Matrix4();
	const bone = new THREE.Matrix4();
	const toWorld = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
	const n = new THREE.Vector3();
	for (let i = 0; i < position.count; i++) {
		mesh.getVertexPosition(i, at).applyMatrix4(mesh.matrixWorld).toArray(points, i * 3);
		if (!normal) {
			continue;
		}
		skin.elements.fill(0);
		for (let k = 0; k < 4; k++) {
			const w = weight.getComponent(i, k);
			if (w !== 0) {
				bone.fromArray(bones, index.getComponent(i, k) * 16);
				for (let e = 0; e < 16; e++) {
					skin.elements[e]! += bone.elements[e]! * w;
				}
			}
		}
		skin.premultiply(mesh.bindMatrixInverse).multiply(mesh.bindMatrix);
		n.fromBufferAttribute(normal, i).transformDirection(skin).applyMatrix3(toWorld).normalize().toArray(normals, i * 3);
	}
	baked.setAttribute('position', new THREE.BufferAttribute(points, 3));
	if (normal) {
		baked.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
	}
	return baked;
}

/**
 * What an exported model needs of how it was drawn: whether it casts and takes shadows, its draw order, and how it
 * moves by itself (`userData.animate`, a {@link PreviewAnimation}), if it does.
 */
function drawUserData(object:THREE.Object3D):{ [key:string]:unknown } {
	const { animate } = object.userData as { animate?:PreviewAnimation };
	return { castShadow: object.castShadow, receiveShadow: object.receiveShadow, renderOrder: object.renderOrder, frustumCulled: object.frustumCulled, ...animate ? { animate } : {} };
}

/** Whether `object` is one a skeleton moves: a skinned body, or what it holds (a child of a bone). */
function isOnSkeleton(object:THREE.Object3D):boolean {
	for (let o:THREE.Object3D | null = object; o; o = o.parent) {
		if ((o as THREE.SkinnedMesh).isSkinnedMesh || (o as THREE.Bone).isBone) {
			return true;
		}
	}
	return false;
}

/** Builds the models of a preview: each mesh copied with stand-in materials carrying their recipes, at the pose it stands in. */
class PreviewModels {
	public readonly world = new THREE.Group();
	public readonly characters = new THREE.Group();
	public readonly backdrop = new THREE.Group();
	private readonly _materials = new Map<THREE.Material, THREE.Material>();
	private readonly _geometries = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();

	/** A stand-in for `material`, carrying its maps and its recipe (`userData.preview`); nothing for a kind a preview does not carry. */
	public material(material:THREE.Material):THREE.Material | undefined {
		let standIn = this._materials.get(material);
		if (!standIn) {
			const recipe = previewRecipe(material);
			if (!recipe) {
				return undefined;
			}
			const { map, normalMap } = material as THREE.MeshStandardMaterial;
			standIn = new THREE.MeshStandardMaterial({ name: recipe.name, map: map ?? null, normalMap: normalMap ?? null });
			standIn.userData = { preview: recipe };
			this._materials.set(material, standIn);
		}
		return standIn;
	}

	/**
	 * `mesh` copied into `into`, where it stands in the world, or those of its instances `view` sees (all without one). A
	 * sprite is written as a square marked `userData.sprite` (its `center`).
	 */
	public add(mesh:THREE.Mesh | THREE.Sprite, into:THREE.Group, view?:OrbitView):void {
		if ((mesh as THREE.Sprite).isSprite) {
			const standIn = this.material(mesh.material as THREE.Material);
			if (standIn) {
				const square = new THREE.Mesh(SPRITE_SQUARE, standIn);
				square.userData = { ...drawUserData(mesh), sprite: { center: (mesh as THREE.Sprite).center.toArray() } };
				mesh.matrixWorld.decompose(square.position, square.quaternion, square.scale);
				into.add(square);
			}
			return;
		}
		const materials = [mesh.material].flat().map((m) => this.material(m));
		if (materials.some((m) => !m)) {
			return;
		}
		const material = Array.isArray(mesh.material) ? materials as THREE.Material[] : materials[0]!;
		const geometry = mesh.geometry;
		if (!geometry.boundingSphere) {
			geometry.computeBoundingSphere();
		}
		if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
			into.add(Object.assign(new THREE.Mesh(bakePose(mesh as THREE.SkinnedMesh), material), { userData: drawUserData(mesh) }));
			return;
		}
		const copy = (mesh as THREE.InstancedMesh).isInstancedMesh
			? this.instances(mesh as THREE.InstancedMesh, material, view)
			: new THREE.Mesh(bareGeometry(geometry, this._geometries), material);
		if (!copy) {
			return;
		}
		copy.name = mesh.name;
		copy.userData = drawUserData(mesh);
		mesh.matrixWorld.decompose(copy.position, copy.quaternion, copy.scale);
		if (view) {
			copy.updateMatrixWorld();
			const instances = copy as THREE.InstancedMesh;
			if (instances.isInstancedMesh) {
				instances.computeBoundingSphere();
			}
			else if (!copy.geometry.boundingSphere) {
				copy.geometry.computeBoundingSphere();
			}
			const bounds = instances.isInstancedMesh ? instances.boundingSphere! : copy.geometry.boundingSphere!;
			// How near the camera comes, so a packer may simplify what is only seen from afar the more.
			copy.userData.seenFrom = Math.round(view.nearest(sphere.copy(bounds).applyMatrix4(copy.matrixWorld)));
		}
		into.add(copy);
	}

	/** The instances of `mesh` `view` sees, all of them without one; nothing when none is. */
	private instances(mesh:THREE.InstancedMesh, material:THREE.Material | THREE.Material[], view:OrbitView | undefined):THREE.InstancedMesh | undefined {
		const kept:number[] = [];
		for (let i = 0; i < mesh.count; i++) {
			mesh.getMatrixAt(i, instance);
			sphere.copy(mesh.geometry.boundingSphere!).applyMatrix4(instance).applyMatrix4(mesh.matrixWorld);
			if (!view || view.sees(sphere, mesh.castShadow ? SHADOW_MARGIN : 0)) {
				kept.push(i);
			}
		}
		if (kept.length === 0) {
			return undefined;
		}
		const copy = new THREE.InstancedMesh(bareGeometry(mesh.geometry, this._geometries), material, kept.length);
		const color = new THREE.Color();
		kept.forEach((from, to) => {
			mesh.getMatrixAt(from, instance);
			copy.setMatrixAt(to, instance);
			if (mesh.instanceColor) {
				mesh.getColorAt(from, color);
				copy.setColorAt(to, color);
			}
		});
		return copy;
	}
}

/**
 * Every mesh and sprite under `root` that shows, but what is under `skip`, each LOD by the level `view` gives it (as
 * shown now without one); into `marks`, what else shows that animates by itself.
 */
function shownMeshes(root:THREE.Object3D, skip:readonly THREE.Object3D[], view?:OrbitView, marks:THREE.Object3D[] = [], found:(THREE.Mesh | THREE.Sprite)[] = []):(THREE.Mesh | THREE.Sprite)[] {
	if (!root.visible || skip.includes(root)) {
		return found;
	}
	if ((root as THREE.LOD).isLOD && view) {
		const level = view.levelOf(root as THREE.LOD);
		// The level shows whether or not three shows it now: its own children are walked.
		for (const child of level?.children ?? []) {
			shownMeshes(child, skip, view, marks, found);
		}
		return found;
	}
	if ((root as THREE.Mesh).isMesh || (root as THREE.Sprite).isSprite) {
		found.push(root as THREE.Mesh | THREE.Sprite);
	}
	else if (root.userData.animate) {
		marks.push(root);
	}
	for (const child of root.children) {
		shownMeshes(child, skip, view, marks, found);
	}
	return found;
}

/** The lamps lighting the world within `reach` of `pivot` now: point lights asking for a light slot, and spots with no cookie or a {@link polygonCookie}. */
function lamps(world:World, pivot:THREE.Vector3, reach:number):PreviewLight[] {
	const found:PreviewLight[] = [];
	world.native.traverse((node) => {
		const point = node as THREE.PointLight;
		const spot = node as THREE.SpotLight;
		const isPoint = point.isPointLight && point.userData.wantsSlot === true;
		const cookie = spot.map?.userData.corners as { x:number; y:number }[] | undefined;
		const isSpot = spot.isSpotLight && spot.visible && (!spot.map || !!cookie);
		if (!isPoint && !isSpot) {
			return;
		}
		node.getWorldPosition(at);
		if (Math.hypot(at.x - pivot.x, at.z - pivot.z) - point.distance > reach) {
			return;
		}
		const light:PreviewLight = {
			kind: isPoint ? 'point' : 'spot',
			at: { x: at.x, y: at.y, z: at.z },
			color: point.color.getHex(),
			intensity: point.intensity,
			range: point.distance,
			decay: point.decay,
			castShadow: point.userData.wantsShadow === true,
			shadowNear: point.shadow.camera.near,
		};
		if (isSpot) {
			const toward = spot.target.getWorldPosition(new THREE.Vector3());
			Object.assign(light, { toward: { x: toward.x, y: toward.y, z: toward.z }, angle: spot.angle, penumbra: spot.penumbra, cookie });
		}
		found.push(light);
	});
	return found;
}

async function glb(root:THREE.Object3D):Promise<ArrayBuffer> {
	return await new GLTFExporter().parseAsync(root, { binary: true }) as ArrayBuffer;
}

/**
 * A light preview of `world` as its renderer drew it last: the meshes its camera can show as it circles what it looks
 * at `speed` radians a second, or from any of `stills` (in view, or close enough to it to shade it; each LOD at the
 * level the nearest of those poses draws it), skinned bodies frozen in the pose they stand in, the renderer's
 * backdrop, and the look, lamps, orbit and stills to show them with. The world's camera must carry a {@link CameraRig}.
 * Whatever moves by itself keeps its {@link PreviewAnimation} (`userData.animate`), for the preview's animators to move it
 * on. Points, lines and materials it cannot carry ({@link previewRecipe}) are left out. Runs where a DOM can write pictures.
 */
export async function exportPreview(world:World, speed:number, stills:readonly PreviewOrbit[] = []):Promise<PreviewExport> {
	const renderer = world.renderer;
	const camera = renderer?.findCamera();
	const rig = camera?.gameObject.getComponent(CameraRig);
	if (!renderer?.look || !camera || !rig) {
		throw new Error('exportPreview needs a renderer with a look, and a camera on a rig');
	}
	world.native.updateMatrixWorld(true);
	const eye = camera.native;
	const pivot = eye.getWorldPosition(new THREE.Vector3()).add(eye.getWorldDirection(forward).multiplyScalar(rig.distance));
	const reach = camera.far + rig.distance * Math.cos(rig.pitch);
	const orbit:PreviewOrbit = {
		pivot: { x: pivot.x, y: pivot.y, z: pivot.z },
		yaw: rig.yaw,
		pitch: rig.pitch,
		distance: rig.distance,
		speed,
		fov: camera.fov,
		near: camera.near,
		far: camera.far,
	};
	// As wide as the view is ever drawn: a wider canvas crops to its cover picture.
	const view = new OrbitView([orbit, ...stills], camera.coverAspect ?? eye.aspect);
	const models = new PreviewModels();
	const marks:THREE.Object3D[] = [];
	for (const mesh of shownMeshes(world.native, [renderer.backdrop, renderer.skyDome, eye], view, marks)) {
		if (!mesh.geometry.boundingSphere) {
			mesh.geometry.computeBoundingSphere();
		}
		sphere.copy(mesh.geometry.boundingSphere!).applyMatrix4(mesh.matrixWorld);
		const isInstanced = (mesh as THREE.InstancedMesh).isInstancedMesh;
		if (isInstanced || view.sees(sphere, mesh.castShadow ? SHADOW_MARGIN : 0)) {
			(mesh as THREE.SkinnedMesh).skeleton?.update();
			models.add(mesh, isOnSkeleton(mesh) ? models.characters : models.world, view);
		}
	}
	// What animates by itself but draws nothing of its own (smoke rising from a chimney) stays as a node where it stands.
	for (const mark of marks) {
		const node = new THREE.Object3D();
		mark.matrixWorld.decompose(node.position, node.quaternion, node.scale);
		if (Math.hypot(node.position.x - pivot.x, node.position.z - pivot.z) <= reach) {
			node.userData = { animate: mark.userData.animate as PreviewAnimation };
			models.world.add(node);
		}
	}
	// The backdrop where it stands round the camera: in its own frame, as the renderer fits it to a camera.
	const toBackdrop = renderer.backdrop.matrixWorld.clone().invert();
	for (const mesh of shownMeshes(renderer.backdrop, [])) {
		models.add(mesh, models.backdrop);
		models.backdrop.children.at(-1)?.applyMatrix4(toBackdrop);
	}
	const files:{ [name:string]:ArrayBuffer } = {};
	const layers:string[] = [];
	for (const [name, group] of [['world.glb', models.world], ['characters.glb', models.characters]] as const) {
		if (group.children.length > 0) {
			files[name] = await glb(group);
			layers.push(name);
		}
	}
	const backdrop = models.backdrop.children.length > 0 ? 'backdrop.glb' : undefined;
	if (backdrop) {
		files[backdrop] = await glb(models.backdrop);
	}
	const setup:PreviewSetup = {
		look: { ...renderer.look, ink: renderer.outline.color.getHex() },
		lightLevel: world.lightLevel,
		isClearOfFog: renderer.isClearOfFog,
		sunArea: renderer.sunArea,
		orbit,
		stills: [...stills],
		lights: lamps(world, pivot, reach),
		layers,
		backdrop,
	};
	return { setup, files };
}

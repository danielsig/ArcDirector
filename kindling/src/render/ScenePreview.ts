import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { Game } from '../core/Game.js';
import { GameObject } from '../core/GameObject.js';
import { Camera } from './Camera.js';
import { polygonCookie } from './Light.js';
import { previewMaterial, type PreviewMaterial } from './preview-material.js';
import type { PreviewAnimation, PreviewExport, PreviewLight, PreviewOrbit, PreviewSetup } from './preview-export.js';

/** A scene preview loaded and ready to show: its models with their materials and lamps, its backdrop, and its setup. */
export interface PreviewScene {
	setup:PreviewSetup;
	root:THREE.Group;
	backdrop:THREE.Group | undefined;
	/** What moves by itself ({@link PreviewAnimation}), its animator's settings on `userData.animate`. */
	animated:THREE.Object3D[];
}

/** The moment an animator moves its object to: the preview's clock (s), the frame's step, and where the camera is. */
export interface PreviewClock {
	time:number;
	dt:number;
	eye:THREE.Vector3;
}

/** Moves `object` on to `clock`, as its `userData.animate` says; called every frame. */
export type PreviewAnimator = (object:THREE.Object3D, clock:Readonly<PreviewClock>)=>void;

/** `url` fetched, or an error naming it if it is not there. */
async function fetchOK(url:string | URL):Promise<Response> {
	const response = await fetch(url);
	if (!response.ok) {
		throw new Error(`no scene preview at ${String(url)} (${response.status})`);
	}
	return response;
}

/** What a preview's model file keeps of how each mesh was drawn ({@link exportPreview}). */
interface DrawUserData {
	castShadow?:boolean;
	receiveShadow?:boolean;
	renderOrder?:number;
	frustumCulled?:boolean;
	sprite?:{ center:[number, number] };
}

/** Frames drawn whole, shaders built and shadows baked, before a preview counts as drawn and starts circling. */
const STEADY_FRAMES = 2;

/** Shadow bias of a lamp, as a Kindling `Light` gives it. */
const NORMAL_BIAS = 0.04;

function lamp(light:PreviewLight):THREE.Light {
	const { at } = light;
	if (light.kind === 'spot') {
		const spot = new THREE.SpotLight(light.color, light.intensity, light.range, light.angle, light.penumbra, light.decay);
		spot.position.set(at.x, at.y, at.z);
		spot.target.position.set(light.toward?.x ?? at.x, light.toward?.y ?? at.y - 1, light.toward?.z ?? at.z);
		spot.shadow.normalBias = NORMAL_BIAS;
		spot.shadow.camera.near = light.shadowNear;
		spot.shadow.camera.updateProjectionMatrix();
		spot.userData.wantsShadow = light.castShadow;
		spot.map = light.cookie ? polygonCookie(light.cookie) : null;
		spot.add(spot.target);
		spot.target.position.sub(spot.position);
		return spot;
	}
	const point = new THREE.PointLight(light.color, light.intensity, light.range, light.decay);
	point.position.set(at.x, at.y, at.z);
	point.shadow.bias = 0;
	point.shadow.normalBias = NORMAL_BIAS;
	point.shadow.camera.near = light.shadowNear;
	point.shadow.camera.far = light.range + 0.1;
	point.shadow.camera.updateProjectionMatrix();
	point.userData.wantsSlot = true;
	point.userData.wantsShadow = light.castShadow;
	return point;
}

/**
 * `object`'s meshes drawn as their recipes say, with the draw settings they were written with; a square marked as a
 * sprite becomes the sprite again.
 */
function dress(object:THREE.Object3D, patchSources:readonly THREE.Material[]):void {
	const made = new Map<THREE.Material, THREE.Material>();
	const remake = (standIn:THREE.Material):THREE.Material => {
		let material = made.get(standIn);
		if (!material) {
			const { map, normalMap } = standIn as THREE.MeshStandardMaterial;
			material = previewMaterial(standIn.userData.preview as PreviewMaterial, { map, normalMap }, patchSources);
			made.set(standIn, material);
			standIn.dispose();
		}
		return material;
	};
	const meshes:THREE.Mesh[] = [];
	object.traverse((node) => {
		if ((node as THREE.Mesh).isMesh) {
			meshes.push(node as THREE.Mesh);
		}
	});
	for (const mesh of meshes) {
		const { castShadow, receiveShadow, renderOrder, frustumCulled, sprite } = mesh.userData as DrawUserData;
		const material = Array.isArray(mesh.material) ? mesh.material.map(remake) : remake(mesh.material);
		let drawn:THREE.Mesh | THREE.Sprite = mesh;
		if (sprite) {
			drawn = new THREE.Sprite(material as THREE.SpriteMaterial);
			drawn.center.fromArray(sprite.center);
			drawn.userData = mesh.userData;
			// The square may come back resized (a quantized file scales its node instead): the sprite takes the square's own size and middle.
			mesh.geometry.computeBoundingBox();
			const box = mesh.geometry.boundingBox!;
			mesh.updateMatrix();
			box.getCenter(drawn.position).applyMatrix4(mesh.matrix);
			drawn.quaternion.copy(mesh.quaternion);
			box.getSize(drawn.scale).multiply(mesh.scale).setZ(mesh.scale.z);
			mesh.parent?.add(drawn);
			mesh.removeFromParent();
			mesh.geometry.dispose();
		}
		else {
			mesh.material = material;
		}
		// Attributes of a host's own (not glTF's) come back from the file with a leading underscore.
		for (const name of Object.keys(drawn.geometry.attributes)) {
			if (name.startsWith('_')) {
				drawn.geometry.setAttribute(name.slice(1), drawn.geometry.getAttribute(name));
				drawn.geometry.deleteAttribute(name);
			}
		}
		drawn.castShadow = castShadow ?? false;
		drawn.receiveShadow = receiveShadow ?? false;
		drawn.renderOrder = renderOrder ?? 0;
		drawn.frustumCulled = frustumCulled ?? true;
	}
}

/** Frees what `object` holds on the GPU: geometries (but the sprites' shared one), materials and their maps, spots' cookies. */
function free(object:THREE.Object3D):void {
	object.traverse((node) => {
		(node as THREE.SpotLight).map?.dispose();
		const mesh = node as THREE.Mesh;
		if (!mesh.isMesh && !(node as THREE.Sprite).isSprite) {
			return;
		}
		if (mesh.isMesh) {
			mesh.geometry.dispose();
		}
		for (const material of [mesh.material].flat()) {
			const { map, normalMap } = material as THREE.MeshStandardMaterial;
			map?.dispose();
			normalMap?.dispose();
			material.dispose();
		}
	});
}

/**
 * A scene drawn from its preview ({@link exportPreview}): models, lamps and look, no simulation, the camera circling
 * as the preview's orbit says from the moment the preview has drawn whole. One preview shows at a time; showing
 * another swaps it in on the same canvas, so shaders built for one serve the next.
 */
export class ScenePreview extends Game {
	/** Materials whose shader edits a preview's materials take back, by key ({@link previewMaterial}). */
	public patchSources:readonly THREE.Material[] = [];
	/** What moves what animates by itself, by its {@link PreviewAnimation}'s `kind`; a kind with none stands still. */
	public animators:{ readonly [kind:string]:PreviewAnimator } = {};
	private readonly _clock:PreviewClock = { time: 0, dt: 0, eye: new THREE.Vector3() };
	private readonly _camera:GameObject;
	private readonly _lens:Camera;
	private _shown:PreviewScene | undefined;
	private _orbit:PreviewOrbit | undefined;
	/** Seconds the shown preview has circled. */
	private _circled = 0;
	private _isWhole = false;
	/** Frames in a row drawn with nothing waiting on its shaders and every shadow baked. */
	private _steadyFrames = 0;
	private _drawn:()=>void = () => {};

	/** `coverAspect` frames the view as a picture of that width over height covering the canvas ({@link Camera.coverAspect}). */
	constructor(coverAspect?:number) {
		super();
		// The menu stays smooth beside another window.
		this.unfocusedHz = Infinity;
		this._camera = new GameObject('PreviewCamera', 'PreviewCamera');
		this._lens = this._camera.addComponent(Camera, { coverAspect });
		this.world.add(this._camera);
		this.world.audio.muted = true;
	}

	/** The preview whose setup is at `url` (a folder's `preview.json`), its model files fetched beside it: bytes only, nothing decoded. */
	public static async fetch(url:string):Promise<PreviewExport> {
		const setup = await (await fetchOK(url)).json() as PreviewSetup;
		const names = [...setup.layers, ...setup.backdrop ? [setup.backdrop] : []];
		const files = await Promise.all(names.map(async (name) => (await fetchOK(new URL(name, new URL(url, location.href)))).arrayBuffer()));
		return { setup, files: Object.fromEntries(names.map((name, i) => [name, files[i]!])) };
	}

	/** The preview's models decoded, dressed in their materials and lit by its lamps, ready to {@link show}. */
	public async load({ setup, files }:PreviewExport):Promise<PreviewScene> {
		const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
		const parse = async (name:string):Promise<THREE.Group> => {
			const gltf = await loader.parseAsync(files[name]!, '');
			dress(gltf.scene, this.patchSources);
			return gltf.scene;
		};
		const root = new THREE.Group();
		root.name = 'Preview';
		for (const layer of await Promise.all(setup.layers.map(parse))) {
			root.add(layer);
		}
		for (const light of setup.lights) {
			root.add(lamp(light));
		}
		const backdrop = setup.backdrop ? await parse(setup.backdrop) : undefined;
		const animated:THREE.Object3D[] = [];
		for (const part of [root, backdrop]) {
			part?.traverse((node) => {
				if (node.userData.animate) {
					animated.push(node);
				}
			});
		}
		return { setup, root, backdrop, animated };
	}

	/**
	 * Shows `scene` from the start of its orbit (or of `orbit`, one of its `stills`, say), held still; resolves once
	 * it has drawn whole, nothing waiting on its shaders and every shadow baked, and starts circling then, so its first
	 * moving frame has its final shadows.
	 */
	public show(scene:PreviewScene, orbit:PreviewOrbit = scene.setup.orbit):Promise<void> {
		this.hide();
		const { setup } = scene;
		Object.assign(this._lens, { fov: orbit.fov, near: orbit.near, far: orbit.far });
		this.world.lightLevel = setup.lightLevel;
		const renderer = this.renderer;
		if (renderer) {
			renderer.isClearOfFog = setup.isClearOfFog;
			renderer.sunArea = setup.sunArea;
			renderer.applyLook(setup.look);
		}
		this.world.native.add(scene.root);
		if (scene.backdrop) {
			renderer?.backdrop.add(scene.backdrop);
		}
		this._shown = scene;
		this._orbit = orbit;
		this._circled = 0;
		this._isWhole = false;
		this._steadyFrames = 0;
		this.place();
		return new Promise((resolve) => {
			this._drawn = resolve;
		});
	}

	/** Frees `scene` from the GPU, taking it off first if it shows. */
	public forget(scene:PreviewScene):void {
		if (this._shown === scene) {
			this.hide();
		}
		free(scene.root);
		if (scene.backdrop) {
			free(scene.backdrop);
		}
	}

	public override tick(dt:number):void {
		super.tick(dt);
		if (this._isWhole) {
			this._circled += Math.min(dt, 0.05);
		}
		this.place();
		this.animate(dt);
	}

	protected override draw(now:number):void {
		super.draw(now);
		if (!this._shown || this._isWhole) {
			return;
		}
		const renderer = this.renderer;
		const isSteady = !renderer?.heldForShaders && !renderer?.shadowsSettling;
		this._steadyFrames = isSteady ? this._steadyFrames + 1 : 0;
		if (this._steadyFrames >= STEADY_FRAMES) {
			this._isWhole = true;
			this._drawn();
		}
	}

	private hide():void {
		if (!this._shown) {
			return;
		}
		this._shown.root.removeFromParent();
		this._shown.backdrop?.removeFromParent();
		this._shown = undefined;
	}

	/** Moves on what animates by itself in the shown preview. */
	private animate(dt:number):void {
		const animated = this._shown?.animated;
		if (!animated) {
			return;
		}
		const clock = this._clock;
		clock.time = this.world.time;
		clock.dt = dt;
		this._lens.native.getWorldPosition(clock.eye);
		for (const object of animated) {
			this.animators[(object.userData.animate as PreviewAnimation).kind]?.(object, clock);
		}
	}

	/** The camera where the orbit has carried it: round the pivot, its distance away, looking down at it. */
	private place():void {
		const orbit = this._shown && this._orbit;
		if (!orbit) {
			return;
		}
		const yaw = orbit.yaw + orbit.speed * this._circled;
		const behind = orbit.distance * Math.cos(orbit.pitch);
		const transform = this._camera.transform;
		transform.position.x = orbit.pivot.x + Math.sin(yaw) * behind;
		transform.position.y = orbit.pivot.y + orbit.distance * Math.sin(orbit.pitch);
		transform.position.z = orbit.pivot.z + Math.cos(yaw) * behind;
		transform.setWorldRotation(-orbit.pitch, yaw, 0);
	}
}

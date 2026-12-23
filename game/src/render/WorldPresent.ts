import { underInk, type Camera, type GameObject } from '@arc-director/kindling';
import * as THREE from 'three';
import { DemoMeshRenderer } from '../engine/demo-mesh-renderer';
import type { DemoWorld } from '../engine/demo-world';
import { buildChunkMesh } from './build-chunk-mesh';
import { sheetReady, showFlameFrame } from './spritesheet';
import { natureReady, tickNature, untrackNature } from './nature';
import { createOutskirts } from '../kit/land/land-mesh';
import { planOutskirts, type OutskirtHeights, type Surface } from '../kit/land/land';
import { repaintCurrents, type Currents } from '../kit/land/currents';
import { disposeGrassBatch, syncGrassBatch } from '../kit/land/grass-batch';
import { nearestPickup } from '../items/pickup';
import { TERRAIN } from '../world/terrain-kinds';
import type { DemoChunk } from '../world/demo-chunk';
import { Torch } from '../kit/torches/torch';

const worldPos = new THREE.Vector3();
const camPos = new THREE.Vector3();
const camQuat = new THREE.Quaternion();
const camEuler = new THREE.Euler();
/** Meters past the camera's sight a chunk's ground stays built, so a camera moving along a chunk's edge does not build it again and again. */
const GROUND_KEPT_PAST_SIGHT = 8;

/** Chunk, item and glow presentation on Kindling's scene graph. Things present themselves, in their own `lateUpdate`. */
export class WorldPresent {
	public detailMaps = true;
	private _camera:THREE.Camera = new THREE.PerspectiveCamera();
	private _host:THREE.Scene | null = null;
	private readonly _chunkMeshes = new Map<string, THREE.Group>();
	private readonly _liveChunks = new Set<string>();
	/** What the outskirts were built from: the nature art, and the revisions of the chunks on the map's edge. */
	private _outskirtsKey = '';
	private _outskirts:THREE.Group | null = null;
	/** The currents each chunk's ground and the outskirts were painted with, so a change to the water anywhere flows on in all of them. */
	private readonly _paintedWith = new WeakMap<THREE.Object3D, Currents>();
	private _pickupGlow:THREE.Mesh | null = null;
	private _pickupGlowMap:THREE.CanvasTexture | null = null;
	private _camPitch = 0;

	/** The land past the map's edge, every chunk of the scene's, loaded or not: again when the river art arrives or an edge chunk changes. */
	public mountOutskirts(world:DemoWorld, ground:Surface = 'meadow', heights?:OutskirtHeights):void {
		const map = world.terrain.bounds();
		if (!sheetReady() || !map) {
			return;
		}
		const onEdge = (c:DemoChunk):boolean => {
			const [x, z, span] = [c.worldOriginX(), c.worldOriginZ(), c.size * c.cellSize];
			return x === map.minX || z === map.minZ || x + span === map.maxX || z + span === map.maxZ;
		};
		const key = `${natureReady()} ${JSON.stringify(world.terrain.beyond)} ${world.terrain.chunks.filter(onEdge).map((c) => world.terrain.revision(c)).join(',')}`;
		if (this._outskirts && this._outskirtsKey === key) {
			this.keepFlowing(this._outskirts, world.terrain.currents);
			return;
		}
		if (this._outskirts) {
			this.releaseObject(this._outskirts);
			this._outskirts = null;
		}
		// Out as far as the fog lets anyone see.
		const fog = world.native.fog as THREE.Fog | null;
		this._outskirts = createOutskirts(planOutskirts(world.terrain, ground, heights, fog?.far));
		this._outskirtsKey = key;
		this._paintedWith.set(this._outskirts, world.terrain.currents);
		world.native.add(this._outskirts);
	}

	/**
	 * The ground, walls, dressing and grass of each loaded chunk within `camera`'s sight (of every loaded one without a
	 * camera), built again when its tiles change; those of the rest are freed.
	 */
	public syncChunks(world:DemoWorld, camera?:Camera):void {
		if (!sheetReady()) {
			return;
		}
		if (!natureReady() && worldNeedsNature(world)) {
			return;
		}
		this._liveChunks.clear();
		const eye = camera?.gameObject.transform.position;
		const sight = camera?.sight ?? Infinity;
		const shown:DemoChunk[] = [];
		for (const chunk of world.terrain.loaded) {
			const built = this._chunkMeshes.get(chunk.id);
			if (eye && chunk.distanceTo(eye.x, eye.z) > sight + (built ? GROUND_KEPT_PAST_SIGHT : 0)) {
				continue;
			}
			this._liveChunks.add(chunk.id);
			shown.push(chunk);
			if (built?.userData.revision !== world.terrain.revision(chunk)) {
				if (built) {
					this.releaseObject(built);
				}
				const mesh = buildChunkMesh(chunk, world.terrain);
				world.native.add(mesh);
				this._chunkMeshes.set(chunk.id, mesh);
				this._paintedWith.set(mesh, world.terrain.currents);
			}
			else {
				this.keepFlowing(built, world.terrain.currents);
			}
		}
		for (const [id, mesh] of this._chunkMeshes) {
			if (!this._liveChunks.has(id)) {
				this.releaseObject(mesh);
				this._chunkMeshes.delete(id);
			}
		}
		syncGrassBatch(world.native, world, shown);
	}

	/** Paints `object`'s water with `currents` when it was painted with others. */
	private keepFlowing(object:THREE.Object3D, currents:Currents):void {
		if (this._paintedWith.get(object) !== currents) {
			repaintCurrents(object, currents);
			this._paintedWith.set(object, currents);
		}
	}

	public sync(world:DemoWorld, camera:THREE.Camera):void {
		this._host = world.native;
		this._camera = camera;
		this._camera.getWorldPosition(camPos);
		this._camera.getWorldQuaternion(camQuat);
		this._camPitch = camEuler.setFromQuaternion(camQuat, 'YXZ').x;
		const player = world.player;
		const focus = player ? nearestPickup(player) : null;
		let focusObj:THREE.Object3D | null = null;
		for (const go of world.objects) {
			const mv = go.getComponent(DemoMeshRenderer);
			const obj = mv?.mesh;
			if (!mv || !mv.visible || !obj) {
				continue;
			}
			if (obj.userData.kind === 'item') {
				obj.rotation.y = -go.transform.yaw;
				this.syncItem(obj, go, go === focus, world.time);
			}
			if (go === focus) {
				focusObj = obj;
			}
		}
		this.syncPickupGlow(focusObj, world.time);
	}

	public tickNature(time:number):void {
		tickNature(time);
	}

	public dispose():void {
		for (const mesh of this._chunkMeshes.values()) {
			this.releaseObject(mesh);
		}
		this._chunkMeshes.clear();
		if (this._outskirts) {
			this.releaseObject(this._outskirts);
			this._outskirts = null;
		}
		disposeGrassBatch();
		if (this._pickupGlow) {
			const mat = this._pickupGlow.material as THREE.MeshBasicMaterial;
			mat.map?.dispose();
			this.releaseObject(this._pickupGlow);
			this._pickupGlow = null;
			this._pickupGlowMap = null;
		}
	}

	private releaseObject(obj:THREE.Object3D):void {
		const ao = obj.userData.aoMap as THREE.Texture | undefined;
		if (ao) {
			ao.dispose();
			obj.userData.aoMap = undefined;
		}
		obj.removeFromParent();
		obj.traverse((node) => {
			if (node instanceof THREE.Light) {
				node.dispose();
			}
			const mesh = node as THREE.Mesh;
			if (mesh.geometry && !mesh.geometry.userData.shared) {
				mesh.geometry.dispose();
			}
			const mat = mesh.material;
			const list = Array.isArray(mat) ? mat : mat ? [mat] : [];
			for (const m of list) {
				if (m && !m.userData.shared) {
					untrackNature(m);
					m.dispose();
				}
			}
			const clip = node.userData.clipMask as THREE.Texture | undefined;
			if (clip && !clip.userData.shared) {
				clip.dispose();
			}
		});
	}

	private billboardY(obj:THREE.Object3D | undefined | null):void {
		if (!obj) {
			return;
		}
		obj.getWorldPosition(worldPos);
		obj.lookAt(camPos.x, worldPos.y, camPos.z);
	}

	private playHeldFlame(flame:THREE.Mesh, lit:boolean, t:number):void {
		flame.visible = lit;
		if (lit && sheetReady()) {
			showFlameFrame(flame.material as THREE.MeshBasicMaterial, t, 10);
		}
	}

	private syncItem(obj:THREE.Object3D, go:GameObject, highlighted:boolean, t:number):void {
		const body = obj.userData.body as THREE.Object3D | undefined;
		if (body) {
			const pulse = highlighted ? 1.04 + Math.sin(t * 3.4) * 0.03 : 1;
			body.scale.setScalar(pulse);
			const shine = obj.userData.shine as THREE.Material[] | undefined;
			for (const mat of shine ?? []) {
				if (!('emissive' in mat) || !('emissiveIntensity' in mat)) {
					continue;
				}
				const lit = mat as THREE.MeshToonMaterial;
				if (highlighted) {
					lit.emissive.setHex(0xd4b45c);
					lit.emissiveIntensity = 0.55 + (0.5 + 0.5 * Math.sin(t * 3.4)) * 0.7;
				}
				else {
					lit.emissive.setHex(0x000000);
					lit.emissiveIntensity = 0;
				}
			}
			return;
		}
		const sprite = obj.userData.sprite as THREE.Mesh | undefined;
		if (!sprite) {
			return;
		}
		this.billboardY(sprite);
		const pitch = Math.abs(this._camPitch);
		const unflat = 1 / Math.max(Math.cos(pitch), 0.45);
		const pulse = highlighted ? 1.04 + Math.sin(t * 3.4) * 0.03 : 1;
		sprite.scale.x = pulse;
		sprite.scale.y = unflat * pulse;
		const h = (obj.userData.itemH as number | undefined) ?? 0.36;
		sprite.position.y = h * unflat * 0.5 + 0.02;
		const mat = sprite.material;
		if (mat instanceof THREE.MeshLambertMaterial) {
			if (highlighted) {
				mat.emissive.setHex(0xd4b45c);
				mat.emissiveIntensity = 0.24 + (0.5 + 0.5 * Math.sin(t * 3.4)) * 0.22;
			}
			else {
				mat.emissive.setHex(0x000000);
				mat.emissiveIntensity = 0;
			}
		}
		const flame = obj.userData.flame as THREE.Mesh | undefined;
		if (flame) {
			this.playHeldFlame(flame, go.getComponent(Torch)?.lit === true, t);
		}
	}

	private syncPickupGlow(focus:THREE.Object3D | null, t:number):void {
		const glow = this.ensurePickupGlow();
		if (!focus) {
			glow.visible = false;
			return;
		}
		glow.visible = true;
		focus.getWorldPosition(worldPos);
		glow.position.copy(worldPos);
		glow.position.y += 0.04;
		const pulse = 0.5 + 0.5 * Math.sin(t * 3.2);
		glow.scale.setScalar(0.92 + pulse * 0.1);
		const mat = glow.material as THREE.MeshBasicMaterial;
		mat.opacity = 0.72 + pulse * 0.28;
	}

	private ensurePickupGlow():THREE.Mesh {
		if (this._pickupGlow) {
			return this._pickupGlow;
		}
		this._pickupGlowMap = makePickupGlowMap();
		const mat = new THREE.MeshBasicMaterial({
			map: this._pickupGlowMap,
			transparent: true,
			depthWrite: false,
			blending: THREE.AdditiveBlending,
			toneMapped: false,
			side: THREE.DoubleSide,
		});
		underInk(mat);
		const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 0.95), mat);
		mesh.rotation.x = -Math.PI / 2;
		mesh.renderOrder = 2;
		mesh.frustumCulled = false;
		this._host?.add(mesh);
		this._pickupGlow = mesh;
		return mesh;
	}
}

function worldNeedsNature(world:DemoWorld):boolean {
	return world.terrain.chunks.some((chunk) => chunk.tiles.some((tile) => TERRAIN[tile.def].nature));
}

function makePickupGlowMap():THREE.CanvasTexture {
	const size = 128;
	const canvas = document.createElement('canvas');
	canvas.width = size;
	canvas.height = size;
	const ctx = canvas.getContext('2d');
	if (!ctx) {
		return new THREE.CanvasTexture(canvas);
	}
	const cx = size / 2;
	const cy = size / 2;
	const fill = ctx.createRadialGradient(cx, cy, 8, cx, cy, 62);
	fill.addColorStop(0, 'rgba(255, 244, 196, 0.72)');
	fill.addColorStop(0.42, 'rgba(232, 196, 110, 0.28)');
	fill.addColorStop(1, 'rgba(180, 130, 50, 0)');
	ctx.fillStyle = fill;
	ctx.fillRect(0, 0, size, size);
	ctx.beginPath();
	ctx.arc(cx, cy, 40, 0, Math.PI * 2);
	ctx.strokeStyle = 'rgba(255, 236, 180, 0.95)';
	ctx.lineWidth = 3.2;
	ctx.stroke();
	ctx.beginPath();
	ctx.arc(cx, cy, 33, 0, Math.PI * 2);
	ctx.strokeStyle = 'rgba(255, 250, 230, 0.32)';
	ctx.lineWidth = 1.25;
	ctx.stroke();
	const tex = new THREE.CanvasTexture(canvas);
	tex.colorSpace = THREE.SRGBColorSpace;
	return tex;
}

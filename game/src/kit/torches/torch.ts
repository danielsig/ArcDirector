import * as THREE from 'three';
import { AudioSource, Component, MeshRenderer, Rigidbody, mergeParts, type GameObject, type MeshFactory, type PosedPart, type PreviewAnimator, type Vec3 } from '@arc-director/kindling';
import { BoxCollider, Light } from '../../engine/components';
import { DemoMeshRenderer } from '../../engine/demo-mesh-renderer';
import { Order } from '../../engine/order';
import { Item } from '../../items/item-components';
import { flameMaterial, getSheet, sheetReady, showFlameFrame, unlitSpriteMaterial } from '../../render/spritesheet';
import { toon } from '../../render/toon';
import { sharedMesh, thingAt, type Sense, type Thing } from '../thing';
import { wallOffset } from '../walls/thin-wall';
import { playFireSound } from '../../audio/fire-sound';

/** What a torch's flame and its stick animate as in a scene preview: the flame `{ kind, fps, phase }`, the stick `{ kind }`. */
export const TORCH_FLAME = 'torchFlame';
export const TURN_TO_EYE = 'turnToEye';

/** `part` turned about the upright to face `eye`, as a flat flame or stick is. */
function turnToEye(part:THREE.Object3D, eye:THREE.Vector3):void {
	part.lookAt(eye.x, part.getWorldPosition(at).y, eye.z);
}

/** A torch's `flame` showing its frame at `time` (its `userData.animate` says how fast), turned to `eye`. */
function showTorchFlame(flame:THREE.Object3D, time:number, eye:THREE.Vector3):void {
	const { fps, phase } = flame.userData.animate as { fps:number; phase:number };
	showFlameFrame((flame as THREE.Mesh).material as THREE.MeshBasicMaterial, time, fps, phase);
	turnToEye(flame, eye);
}

/** A torch's flame and stick moving in a scene preview as they do in play. */
export const animateTorchFlame:PreviewAnimator = (object, clock) => showTorchFlame(object, clock.time, clock.eye);
export const animateTurnToEye:PreviewAnimator = (object, clock) => turnToEye(object, clock.eye);

/** Where the camera is, and a flame or stick turned to it. */
const eye = new THREE.Vector3();
const at = new THREE.Vector3();

/** A flame's light (a torch's, a fire's, one held): warm, flickering and casting shadows, `opts` aside. */
export function addFlameLight(go:GameObject, opts:Partial<Light>):Light {
	return go.addComponent(Light, {
		color: 0xff9a4a,
		// How fast it falls off with distance (three.js `decay`: 1 is inverse-linear, 2 inverse-square).
		decay: 1.3,
		range: 11,
		castShadow: true,
		intensityFlicker: 0.75,
		intensityFlickerSpeed: 0.5,
		...opts,
	});
}

/** How bright the sun shines at the least for a flame under it to add nothing: dimmer, it is dusk or the moon. */
const DAYLIGHT = 1.5;
/**
 * How often a flame looks for the sun again at the most (s), and only when it has moved, the sun has, or something was
 * added to the world or taken away (a roof built or taken down over it): each look casts a ray through the whole scene.
 */
const SUN_RECHECK = 1;
/** How far a flame moves before it looks again (m). */
const SUN_MOVED = 0.05;
/** How far behind a flame, away from the sun, its look toward the sun starts (m), so the wall it hangs on counts. */
const SUN_RAY_BACK = 0;
/** Each flame's last look: when, whether the sun shone on it, and what it looked from: the world as it stood, where the flame and the sun were. */
const sunLooks = new WeakMap<GameObject, { at:number; isLit:boolean; structure:number; from:THREE.Vector3; toSun:THREE.Vector3 }>();
const flameAt = new THREE.Vector3();
const sunRay = new THREE.Raycaster();
const toSun = new THREE.Vector3();

/**
 * Whether the sun shines on a flame on `go`, so its own light adds nothing: a ray from it toward the scene's sun meets
 * no mesh (a roof, a canopy, a wall). A scene with no sun has none, nor one at dusk or under the moon.
 */
export function isInSunlight(go:GameObject):boolean {
	const scene = go.world?.native;
	const sun = scene?.children.find((o):o is THREE.DirectionalLight => o instanceof THREE.DirectionalLight && o.visible);
	if (!scene || !sun || sun.intensity < DAYLIGHT) {
		return false;
	}
	const world = go.world!;
	const own = go.transform.object3D;
	toSun.subVectors(sun.position, sun.target.position).normalize();
	(go.getComponent(Light)?.native ?? own).getWorldPosition(flameAt);
	const last = sunLooks.get(go);
	if (last && (world.time - last.at < SUN_RECHECK
		|| (last.structure === world.structure && last.from.distanceTo(flameAt) < SUN_MOVED && last.toSun.equals(toSun)))) {
		return last.isLit;
	}
	sunRay.ray.origin.copy(flameAt).addScaledVector(toSun, -SUN_RAY_BACK);
	sunRay.ray.direction.copy(toSun);
	// Meshes only, its own and whatever moves (a body, an item) hidden meanwhile: a sprite or an effect is no roof, a
	// passer-by would switch the light on, and a sprite cannot be raycast without a camera.
	const hidden = [own, ...world.objects.filter((o) => o.getComponent(Rigidbody)).map((o) => o.transform.object3D)]
		.filter((o) => o.visible);
	const hits:THREE.Intersection[] = [];
	for (const o of hidden) {
		o.visible = false;
	}
	scene.traverseVisible((o) => {
		if (o instanceof THREE.Mesh) {
			o.raycast(sunRay, hits);
		}
	});
	for (const o of hidden) {
		o.visible = true;
	}
	sunLooks.set(go, { at: world.time, isLit: hits.length === 0, structure: world.structure, from: flameAt.clone(), toSun: toSun.clone() });
	return hits.length === 0;
}

/**
 * Whether `light`, on `go`, lights a room: a lamp or a fire that stays where it is and casts shadows. A glow (a potion's,
 * moonlight spilled on the floor, a room's fill) and a light carried about do not.
 */
export function isRoomLight(go:GameObject, light:Light):boolean {
	return light.kind !== 'directional' && light.castShadow && !go.getComponent(Rigidbody);
}

/** How near another light, as a share of the lesser reach, a flame's own light would add little and take a light slot. */
const LIGHT_SPACING = 0.2;

/**
 * Whether a flame on `go` reaching `range` m stands so near another point light that lights a room ({@link isRoomLight}:
 * a glow or a carried light does not) that it is lit by that light rather than its own.
 */
export function isNearLight(go:GameObject, range:number):boolean {
	const p = go.transform.position;
	return !!go.world?.objects.some((other) => {
		const light = other !== go ? other.getComponent(Light) : undefined;
		const q = other.transform.position;
		return light?.kind === 'point' && isRoomLight(other, light) && Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < Math.min(range, light.range) * LIGHT_SPACING;
	});
}

/** How wide a torch's flames sound (m). */
const TORCH_FLAMES = 0.3;

export class Torch extends Component {
	// Its `lateUpdate` too: after the camera's (`Order.camera`), so the flame faces where the camera is this frame.
	public static override order = Order.torch;
	public static override restsUnseen = true;
	public static override saved = ['lit'];
	public lit = true;
	public baseIntensity = 48;
	/** 0–1 start phase so flame loops are not globally synced. */
	public animOffset = Math.random();
	/** Frames per second for the flame sprite. */
	public flickerRate = 7.2 + Math.random() * 6.5;
	/** How far its light reaches (m). */
	public range = 11;
	/** Where its light burns, from its object's origin (m, its own axes). */
	public offset:Vec3 = { x: 0, y: 0, z: 0 };

	/** Its light, at its flame, on while it is lit; none beside another light. */
	public override awake():void {
		if (isNearLight(this.gameObject, this.range)) {
			return;
		}
		const { x, y, z } = this.offset;
		addFlameLight(this.gameObject, { intensity: this.baseIntensity, range: this.range, offsetX: x, offsetY: y, offsetZ: z, positionalFlicker: 0.012, positionalFlickerSpeed: 0.012, enabled: this.lit });
	}

	public override update(dt:number):void {
		this.syncSound();
		const light = this.gameObject.getComponent(Light);
		if (!light) {
			return;
		}
		light.enabled = this.lit && !isInSunlight(this.gameObject);
		if (!light.enabled) {
			return;
		}
		light.intensity = this.baseIntensity * light.pulse(dt);
	}

	/** A wall or standing torch's flames heard while it is lit; one carried as an item is silent. */
	private syncSound():void {
		if (this.gameObject.getComponent(Item)) {
			return;
		}
		const source = this.gameObject.getOrAddComponent(AudioSource);
		if (this.lit === !!source.loop) {
			return;
		}
		if (this.lit) {
			playFireSound(source, TORCH_FLAMES);
			return;
		}
		source.loop = undefined;
	}

	/**
	 * A wall or standing torch's look (one carried is an item's, `WorldPresent`): the holster turned to the wall, the
	 * flame's frame while it is lit, and flame and stick turned to face the camera.
	 */
	public override lateUpdate():void {
		const mesh = this.gameObject.getComponent(MeshRenderer)?.mesh;
		const flame = mesh?.getObjectByName('flame') as THREE.Mesh | undefined;
		if (!mesh || !flame || this.gameObject.getComponent(Item)) {
			return;
		}
		const yaw = this.gameObject.transform.yaw;
		mesh.rotation.y = -yaw;
		const holster = mesh.getObjectByName('holsterRig');
		if (holster) {
			holster.rotation.y = yaw;
		}
		flame.visible = this.lit;
		const camera = this.gameObject.world?.renderer?.findCamera()?.native;
		if (!this.lit || !camera) {
			return;
		}
		flame.userData.animate ??= { kind: TORCH_FLAME, fps: this.flickerRate, phase: this.animOffset };
		const stick = mesh.getObjectByName('stick');
		if (stick) {
			stick.userData.animate ??= { kind: TURN_TO_EYE };
			turnToEye(stick, camera.getWorldPosition(eye));
		}
		showTorchFlame(flame, this.gameObject.world!.time, camera.getWorldPosition(eye));
	}

	/** Seen as a torch on a wall or a pole; one carried as an item is an item. */
	public sense():Sense {
		return this.gameObject.getComponent(Item) ? { tags: [] } : { tags: ['torch'], state: { flame: this.lit ? 'lit' : 'out' } };
	}
}

/** The iron sleeve, rings and plate and the wooden arm and back that hold a wall torch, turned to the wall (`holsterRig`). */
function addTorchHolster(g:THREE.Group):void {
	const y = 0.04;
	const armLen = 0.14;
	const ring = new THREE.TorusGeometry(0.092, 0.024, 6, 12);
	const rig = new THREE.Group();
	rig.name = 'holsterRig';
	const iron:PosedPart[] = [
		{ geo: new THREE.CylinderGeometry(0.078, 0.086, 0.12, 8), y },
		{ geo: ring, y: y - 0.055, rx: Math.PI / 2 },
		{ geo: ring, y: y + 0.055, rx: Math.PI / 2 },
		{ geo: new THREE.BoxGeometry(0.34, 0.42, 0.055), y, z: 0.128 },
	];
	const wood:PosedPart[] = [
		{ geo: new THREE.CylinderGeometry(0.042, 0.05, armLen, 8), y, z: armLen * 0.5, rx: Math.PI / 2 },
		{ geo: new THREE.BoxGeometry(0.22, 0.28, 0.03), y, z: 0.096 },
	];
	for (const [parts, color] of [[iron, 0x8a7060], [wood, 0x7a4e2a]] as const) {
		const mesh = new THREE.Mesh(mergeParts(parts), toon(color));
		mesh.castShadow = true;
		rig.add(mesh);
	}
	g.add(rig);
}

function createTorchMesh():THREE.Group {
	const sheet = getSheet();
	const g = new THREE.Group();

	const stick = new THREE.Mesh(
		new THREE.PlaneGeometry(0.16, 0.42),
		unlitSpriteMaterial(sheet.torchStick),
	);
	stick.name = 'stick';
	stick.position.y = 0.02;
	stick.castShadow = false;
	g.add(stick);

	const flame = new THREE.Mesh(
		new THREE.PlaneGeometry(0.28, 0.38),
		flameMaterial(sheet.flame[0]),
	);
	flame.name = 'flame';
	flame.position.y = 0.4;
	flame.castShadow = false;
	flame.renderOrder = 2;
	g.add(flame);
	addTorchHolster(g);
	return g;
}

/**
 * A torch on a pole, standing on the floor: iron foot, wooden pole, iron cup, and the wall torch's flame. Unlit, like
 * the wall torch's stick: its own light burns a hand over the cup and would wash it white. Casts no shadow either, or
 * the cup would shade the floor around it.
 */
function createStandingTorchMesh():THREE.Group {
	const g = new THREE.Group();
	const iron = new THREE.MeshBasicMaterial({ color: 0x2e2620 });
	const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.2, 0.08, 8).translate(0, 0.04, 0), iron);
	const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 1.34, 7).translate(0, 0.75, 0), new THREE.MeshBasicMaterial({ color: 0x4a2e18 }));
	const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.06, 0.12, 8).translate(0, 1.48, 0), iron);
	g.add(foot, pole, cup);

	const flame = new THREE.Mesh(new THREE.PlaneGeometry(0.28, 0.38), flameMaterial(getSheet().flame[0]));
	flame.name = 'flame';
	flame.position.y = 1.7;
	flame.renderOrder = 2;
	g.add(flame);
	return g;
}

/** A copy of `shared`'s mesh whose flame has a material of its own, to show its own frame. */
function ownFlame(shared:MeshFactory):MeshFactory {
	return () => {
		const mesh = shared();
		const flame = mesh?.getObjectByName('flame') as THREE.Mesh | undefined;
		if (flame) {
			flame.material = flameMaterial(getSheet().flame[0]);
		}
		return mesh;
	};
}

/** How wide a standing torch's pole is across (m): its collider. */
export const STANDING_TORCH_ACROSS = 0.4;

/** Lit torches: on the wall beside their cell (`wall_torch`), or on a pole in the middle of it (`standing_torch`). */
export const torch:Thing = {
	defs: ['wall_torch', 'standing_torch'],
	spawn: (world, chunk, ents) => ents.forEach((ent) => {
		const standing = ent.def === 'standing_torch';
		const off = standing ? { x: 0, z: 0, yaw: 0 } : wallOffset(world.terrain, chunk.tileCoord(ent.localX, ent.localZ));
		const go = thingAt(chunk, ent, `torch_${chunk.id}_${ent.localX}_${ent.localZ}`, 'Torch');
		go.transform.position.x += off.x;
		go.transform.position.y += standing ? 0 : 1.15;
		go.transform.position.z += off.z;
		go.transform.yaw = off.yaw;
		go.addComponent(DemoMeshRenderer, { meshID: standing ? 'torch_stand' : 'torch' });
		if (standing) {
			go.addComponent(BoxCollider, { size: { x: STANDING_TORCH_ACROSS, y: 1, z: STANDING_TORCH_ACROSS }, shape: 'cylinder' });
		}
		go.addComponent(Torch, { lit: true, offset: standing ? { x: 0, y: 1.62, z: 0 } : { x: 0, y: 0.35, z: 0.18 } });
		world.add(go);
	}),
	meshes: {
		torch: ownFlame(sharedMesh(createTorchMesh, sheetReady)),
		torch_stand: ownFlame(sharedMesh(createStandingTorchMesh, sheetReady)),
	},
};

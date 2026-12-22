import { CameraRig, ChunkStreamer, Game, Camera, GameObject, exportPreview, resetAllocID, type PreviewExport, type PreviewOrbit, type Renderer } from '@arc-director/kindling';
import { DemoWorld } from './demo-world';
import { CAMERA_DISTANCE } from './components';
import { PlayerInput } from '../characters/PlayerInput';
import { sceneByID } from '../scenes/scene-registry';
import type { Scene } from '../scenes/scene';
import { SHADOWS } from './demo-game';
import { loadSceneArt, spawnScene } from './spawn-scene';
import { WorldView } from './systems';

/** Radians a second the menu's preview circles. */
const ORBIT_SPEED = 0.06;
/** Meters from the middle of the scene: wide enough to show most of it. */
const ORBIT_DISTANCE = 18;
/** Width over height of the menu's stills of each backdrop, which the menu's previews are framed as. */
export const STILL_ASPECT = 16 / 9;
/** Frames drawn after the scene's art loads before it counts as ready: shadows and lighting take a few to settle. */
const SETTLE_FRAMES = 12;
/** Cameras set round the orbit while a preview is taken (and one at each still), so whatever they could show is loaded and in sight. */
const ORBIT_EYES = 8;

/**
 * A still shot of the scene (a menu card's picture), looking down as the orbit does: at world `x`, `z` on the ground,
 * from `yaw` (0 looks north), `zoom` m off (the game camera's default distance when unset).
 */
export type ShowcaseView = { x:number; z:number; yaw:number; zoom?:number };

/**
 * Point lights the main menu draws at once and how many of them cast shadows: every lit shader is built for them, and
 * each one more makes building them slower, which a hovered card would wait on.
 */
const MENU_LIGHTS = { slots: 4, shadows: 2 };

/** Draws as the main menu does: baked shadows and few lamps, as a backdrop should cost little. */
export function drawAsMenu(renderer:Renderer):void {
	renderer.shadows = SHADOWS.simple.mode;
	renderer.pointShadowMapSize = SHADOWS.simple.point;
	renderer.directionalShadowMapSize = SHADOWS.simple.sun;
	renderer.pointLightSlots = MENU_LIGHTS.slots;
	renderer.maxPointShadows = MENU_LIGHTS.shadows;
}

/**
 * A scene with no one minding it (its `showcase` map, characters and camera, where it has them), as the screenshot script
 * (`game/scripts/shoot-backdrops.mjs`) exports it for the main menu's preview: its camera where the preview starts
 * circling its `orbit` point (else the player's start). Its characters stand where they spawn (no ArcDirector), and it
 * writes no prefs, URL, save or pose, and plays no sound. The view is framed as the preview is shown (covering the
 * screen), and it is `ready` once its art has loaded and settled.
 */
export class Showcase extends Game<DemoWorld> {
	/** Resolves once the scene's art has loaded, nothing waits hidden on its shaders and a few frames are drawn. */
	public readonly ready:Promise<void>;
	private readonly _scene:Scene;
	private readonly _stream:ChunkStreamer;
	private readonly _view:WorldView | undefined;
	private _artLoaded = false;
	private _settleFrames = SETTLE_FRAMES;
	private _settled:()=>void = () => {};

	constructor(sceneID:string) {
		super(new DemoWorld());
		// A headless page has no focus, and still settles at full speed.
		this.unfocusedHz = Infinity;
		const scene = sceneByID(sceneID);
		this._scene = { ...scene, ...scene.showcase };
		resetAllocID();
		if (this.renderer && this._scene.isClearInMenu) {
			this.renderer.isClearOfFog = true;
		}
		// From above, as every backdrop is, whatever carries the scene's own camera.
		const { rig, ...look } = this._scene.camera ?? {};
		const { systems, stream } = spawnScene(this.world, this._scene, look);
		this._stream = stream;
		this._view = systems.getComponent(WorldView);
		if (this.renderer) {
			drawAsMenu(this.renderer);
		}
		const player = this.world.player;
		if (player) {
			player.transform.object3D.visible = false;
			const input = player.getComponent(PlayerInput);
			if (input) {
				input.enabled = false;
			}
		}
		const camera = this.world.findByID('MainCamera');
		const cam = camera?.getComponent(CameraRig);
		if (cam) {
			cam.distance = ORBIT_DISTANCE;
		}
		const lens = camera?.getComponent(Camera);
		if (lens) {
			lens.coverAspect = STILL_ASPECT;
		}
		this.ready = new Promise((resolve) => {
			this._settled = resolve;
		});
		this.world.add(systems);
		const at = this._scene.orbit;
		if (player && at) {
			// The camera follows the player, so the hidden player stands where it looks from.
			const p = player.transform.position;
			p.x = at.x;
			p.z = at.z;
			p.y = this.world.terrain.sample(at.x, at.z)?.worldY ?? p.y;
		}
		stream.stream();
		this.world.audio.muted = true;
	}

	protected override onStart():void {
		void loadSceneArt(this._scene).then(() => {
			this._artLoaded = true;
		});
	}

	public override tick(dt:number):void {
		super.tick(dt);
		// What waits on its shaders is hidden, and shadows bake once things hold still: the settling frames count only once neither waits.
		const isSteady = !this.renderer?.heldForShaders && !this.renderer?.shadowsSettling;
		if (this._artLoaded && this._settleFrames > 0 && isSteady && --this._settleFrames === 0) {
			this._settled();
		}
	}

	/**
	 * The menu's preview of the scene (Kindling's `exportPreview`), circling as the menu shows it, with `stills` as its
	 * still shots: first every chunk the orbit and the stills could show is loaded and drawn, then the world is held still.
	 */
	public async exportPreview(stills:readonly ShowcaseView[] = []):Promise<PreviewExport> {
		await this.ready;
		const camera = this.world.findByID('MainCamera');
		const rig = camera?.getComponent(CameraRig);
		const lens = camera?.getComponent(Camera);
		const target = this.world.player?.transform.position;
		if (!camera || !rig || !lens || !target) {
			throw new Error('Showcase.exportPreview: no camera on a rig, or nothing it follows');
		}
		// How far over what it follows the camera looks at.
		const rise = camera.transform.position.y - rig.distance * Math.sin(rig.pitch) - target.y;
		const shots = stills.map((still):PreviewOrbit => ({
			pivot: { x: still.x, y: (this.world.terrain.sample(still.x, still.z)?.worldY ?? target.y) + rise, z: still.z },
			yaw: still.yaw,
			pitch: rig.pitch,
			distance: still.zoom ?? CAMERA_DISTANCE,
			speed: 0,
			fov: lens.fov,
			near: lens.near,
			far: lens.far,
		}));
		const round = rig.distance * Math.cos(rig.pitch);
		const height = camera.transform.position.y;
		const poses = [
			...Array.from({ length: ORBIT_EYES }, (element, i) => ({ x: target.x, y: height, z: target.z, yaw: rig.yaw + i * 2 * Math.PI / ORBIT_EYES, round })),
			...shots.map(({ pivot, yaw, distance }) => ({ ...pivot, y: pivot.y + distance * Math.sin(rig.pitch), yaw, round: distance * Math.cos(rig.pitch) })),
		];
		const eyes = poses.map(({ x, y, z, yaw, round: away }, i) => {
			const eye = new GameObject(`OrbitEye${i}`);
			eye.addComponent(Camera, { fov: lens.fov, far: lens.far });
			Object.assign(eye.transform.position, { x: x + Math.sin(yaw) * away, y, z: z + Math.cos(yaw) * away });
			return this.world.add(eye);
		});
		this.paused = false;
		this._stream.stream();
		await this.settle();
		// The ground and grass of every loaded chunk, not only those in the main camera's sight, held so while it is taken.
		const view = this._view;
		if (view) {
			view.enabled = false;
			view.present.syncChunks(this.world);
		}
		await this.settle();
		this.paused = true;
		try {
			return await exportPreview(this.world, ORBIT_SPEED, shots);
		}
		finally {
			eyes.forEach((eye) => this.world.destroy(eye));
			if (view) {
				view.enabled = true;
			}
		}
	}

	/** Resolves once nothing waits on its shaders or shadows for a few frames. */
	private settle():Promise<void> {
		this._settleFrames = SETTLE_FRAMES;
		return new Promise((resolve) => {
			this._settled = resolve;
		});
	}
}

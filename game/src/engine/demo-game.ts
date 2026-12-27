import { Game, resetAllocID, type ShadowMode } from '@arc-director/kindling';
import { ArcDirector, gpuMemory } from 'arc-director';
import { DemoWorld } from './demo-world';
import { loadSceneArt, spawnScene } from './spawn-scene';
import { GameHost } from '../director/adapter';
import type { HudModel } from '../ui/hud-model';
import { prefs, type ShadowTier } from '../prefs';
import { flamesToCompile } from '../kit/torches/fire';
import { DEFAULT_SCENE_ID, sceneByID } from '../scenes/scene-registry';
import type { Scene } from '../scenes/scene';
import { DirectorPulse, GroundPick, Hud, MapPan } from './systems';
import { Session } from './Session';
import { PlayerPose } from './PlayerPose';
import { SaveSlot } from './SaveSlot';
import { readURLCamera, readURLMinFps } from './url-view';
import { CameraFocus } from './CameraFocus';
import { syncWaterAudio } from '../audio/water';
import { autoShadowTier } from './auto-shadows';
import { OverheadSight } from './OverheadSight';
import { ChatWindow } from './ChatWindow';

/** Seconds per step a scrub runs the game to its moment in. */
const SCRUB_STEP = 1 / 60;
/** How loud the characters' voices are while the player speaks aloud, so the player is heard over them. */
const TALKING_VOICES = 0.25;
/** How loud music, sound effects and babble are while the player speaks aloud. */
const TALKING_OTHERS = 0.5;
/** Keys the game uses, so the browser does not also scroll, move focus or open Quick Find. */
const GAME_KEYS = new Set([
	'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyE', 'KeyF', 'KeyG', 'KeyH', 'KeyX',
	'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
	'Space', 'Tab', 'Backquote', 'Enter', 'NumpadEnter', 'Escape',
]);

/** What each shadow tier asks of the renderer.
 * Each tier's shadows (map sides in texels):
 * `point` lights, the `sun`'s still map, and the `mover` map moving things cast into round the player (`dynamic` only);
 * how many point lights cast shadows, the nearest (`points`), and of those how many show moving things too (`moving`);
 * and how many point lights shine at once, those that matter most where the camera looks (`lights`, the renderer's
 * `pointLightSlots`): a change builds every lit shader again, so it follows the tier and never play.
 **/
export const SHADOWS:Record<ShadowTier, { mode:ShadowMode; point:number; sun:number; mover:number; points:number; moving:number; lights:number }> = {
	off: { mode: 'off', point: 256, sun: 2048, mover: 1024, points: 0, moving: 0, lights: 16 },
	simple: { mode: 'static', point: 256, sun: 2048, mover: 1024, points: 4, moving: 0, lights: 16 },
	low: { mode: 'dynamic', point: 256, sun: 2048, mover: 1024, points: 4, moving: 2, lights: 24 },
	high: { mode: 'dynamic', point: 512, sun: 4096, mover: 2048, points: 8, moving: 8, lights: 32 },
};

/**
 * The most device pixels a GPU of each tier draws across a CSS pixel (`Renderer.maxPixelRatio`): a slower one draws a
 * dense display at its CSS size, a fraction of the pixels to fill.
 */
const PIXEL_RATIOS:Record<ShadowTier, number> = { off: 1, simple: 1, low: 1, high: 2 };

export class DemoGame extends Game<DemoWorld> {
	public readonly session:Session;
	private readonly _hud:HudModel;
	private readonly _scene:Scene;
	/** Whether the player was talking at the last frame, so the volumes cut only as talking begins. */
	private _wasTalking = false;
	/** The tier of this GPU: what `auto` shadows run as, and how many pixels it is asked to fill. */
	private readonly _autoShadows = autoShadowTier(gpuMemory());

	constructor(hud:HudModel, sceneID = DEFAULT_SCENE_ID) {
		super(new DemoWorld());
		const canvas = this.canvas;
		if (!canvas) {
			throw new Error('Kindling Game needs a document to create a canvas');
		}
		const minFps = readURLMinFps();
		if (minFps !== undefined) {
			this.unfocusedHz = minFps;
		}
		this._hud = hud;
		this._scene = sceneByID(sceneID);
		this.syncDisplay();
		this.world.input.captures = (code) => GAME_KEYS.has(code) || code.startsWith('Digit');
		// Object ids from the start, so a save's match the scene's.
		resetAllocID();
		const { systems } = spawnScene(this.world, this._scene);
		const host = new GameHost(this.world, hud.chat, hud.aiLog, this._scene);
		host.bind(this._scene.direct(host, host.configure(new ArcDirector())));
		systems.addComponent(GroundPick);
		systems.addComponent(MapPan);
		const overheads = {
			healthBars: this._scene.healthBars ?? false,
			carried: this._scene.carried,
			inspect: this._scene.inspect,
			fade: this._scene.camera?.uiFade,
			sight: this._scene.camera?.uiHidesBehindWalls ? new OverheadSight() : undefined,
		};
		systems.addComponent(Hud, { model: hud, director: host, overheads });
		systems.addComponent(ChatWindow, { model: hud, overheads });
		systems.addComponent(DirectorPulse, { director: host });
		systems.addComponent(CameraFocus, { director: host, expr: readURLCamera().focus });
		const pose = systems.addComponent(PlayerPose, { sceneID: this._scene.id });
		const slot = systems.addComponent(SaveSlot, { hud, director: host, sceneID: this._scene.id, pose });
		this.session = systems.addComponent(Session, { hud, director: host, scene: this._scene, pose, slot });
		this.world.add(systems);
		this.session.boot();
	}

	protected override onStart():void {
		this.session.director.connect();
		if (this.canvas) {
			this.world.audio.connectUnlock(this.canvas);
		}
		this.syncAudio();
		void this.world.audio.playMusic(this._scene.music);
		void this.world.audio.resume();
		// The first flame lit would otherwise wait on its shaders.
		void loadSceneArt(this._scene).then(() => this.renderer?.compile(flamesToCompile()));
	}

	public override dispose():void {
		this.session.pose.persist();
		super.dispose();
	}

	public override tick(dt:number):void {
		this.session.poll();
		this.syncDisplay();
		this.paused = this._hud.menuOpen;
		const perf = this.world.perf;
		const start = performance.now();
		const director = perf.totalMS.director;
		// A scrub runs to its moment in small steps, then holds it: each frame poses again at dt 0, nothing moving on.
		for (let left = this.session.scrub ?? 0; left > 1e-6; left -= SCRUB_STEP) {
			super.tick(Math.min(SCRUB_STEP, left));
		}
		if (this.session.scrub !== null) {
			this.session.scrub = 0;
			dt = 0;
		}
		super.tick(dt);
		perf.add('simulate', performance.now() - start - (perf.totalMS.director - director));
		this.syncAudio();
	}

	protected override draw(now:number):void {
		const start = performance.now();
		super.draw(now);
		this.world.perf.add('render', performance.now() - start);
		this.world.perf.frame(now);
	}

	/** Menu display settings onto the renderer. */
	private syncDisplay():void {
		if (!this.renderer) {
			return;
		}
		const display = prefs();
		const shadows = SHADOWS[display.shadows === 'auto' ? this._autoShadows : display.shadows];
		this.renderer.detailMaps = display.detailMaps;
		this.renderer.shadows = shadows.mode;
		this.renderer.pointShadowMapSize = shadows.point;
		this.renderer.maxPointShadows = shadows.points;
		this.renderer.maxMovingShadows = shadows.moving;
		this.renderer.pointLightSlots = shadows.lights;
		this.renderer.directionalShadowMapSize = shadows.sun;
		this.renderer.sunMoverSize = shadows.mover;
		// By the GPU, whatever shadows are chosen.
		this.renderer.maxPixelRatio = PIXEL_RATIOS[this._autoShadows];
		this.renderer.checkShaderErrors = import.meta.env.DEV;
	}

	private syncAudio():void {
		const sound = prefs();
		// The menu quiets the world, not its music; the player speaking quiets every voice, and the rest less.
		const menu = this._hud.menuOpen ? 0.2 : 1;
		const talking = this.session.isTalking && !this._hud.menuOpen;
		const others = talking ? TALKING_OTHERS : 1;
		this.world.audio.musicVolume = (sound.musicMuted ? 0 : sound.music) * others;
		this.world.audio.sfxVolume = sound.sfx * menu * others;
		this.world.audio.voiceVolume = sound.sfx * menu * (talking ? TALKING_VOICES : 1);
		this.world.audio.muted = sound.muted;
		// Down at once as the microphone opens, so the player's first word is heard; back up by gliding.
		if (talking && !this._wasTalking) {
			this.world.audio.snapVolumes();
		}
		this._wasTalking = talking;
		const player = this.world.player;
		if (!player) {
			return;
		}
		// Sounds come from where the camera looks; they fade with distance from the player.
		const p = player.transform.position;
		const ears = { x: p.x, y: p.y + 1.35, z: p.z };
		const cam = this.world.findByID('MainCamera');
		const eye = cam?.transform.position ?? ears;
		this.world.audio.setListener(eye.x, eye.y, eye.z, cam?.transform.yaw ?? player.transform.yaw, ears);
		syncWaterAudio(this.world, p.x, p.z);
	}
}

import { CameraRig, ChunkStreamer, Component, Microphone } from '@arc-director/kindling';
import type { ControlView, JsonValue } from 'arc-director';
import { clamp } from 'arc-director/utils';
import { cueAtPoint } from '../audio/cue';
import { SFX, type SfxName } from '../audio/sfx';
import { bodyArrives, bodyLeaves } from '../render/body-fx';
import { Appearance, Bodiless } from './components';
import { DemoMeshRenderer } from './demo-mesh-renderer';
import type { DemoWorld } from './demo-world';
import { PlayerInput } from '../characters/PlayerInput';
import { stanceOf } from '../characters/moves/pose-body';
import { PlayerPilot } from '../characters/PlayerPilot';
import type { Scene } from '../scenes/scene';
import { GameHost, addModels } from '../director/adapter';
import { isSwitchingMinds, watchSpeech } from '../director/inference';
import { playerSay, playerSayCatalog, playerSpoke } from '../director/player-talk';
import { playAs } from '../director/play-as';
import { dumpLookMaps } from '../director/ai-log-sink';
import type { HudUI } from '../ui/hud-model';
import { TALK_KEY, isTalkKey } from '../ui/bindings';
import { flagsFromURL, LOAD_PREFS, PLAYER_MODES, prefs, setPrefs, watchPrefs, type PlayerMode, type Prefs } from '../prefs';
import { defaultSystemOne } from '../director/hosted';
import { quickBenchRunning } from '../director/quick-bench';
import { readSave } from './game-save';
import { readURLCamera, readURLFlags, readURLView } from './url-view';
import type { PlayerPose } from './PlayerPose';
import type { SaveSlot } from './SaveSlot';
import { characterModel, characterOptions, resolvePlayerKind } from '../render/character-models';
import { spaced } from '../spaced';
import { forgetMadeDefs } from '../items/defs';
import { bindArcControl } from '../control/bind';
import { SkyClock } from '../render/SkyClock';

/** Host session: Vue calls say and the menu's buttons; Kindling runs keys, flags and prefs. */
/** What of `views` the player sees change: each row's kind, name, value, words and whether it is only read, a section's own rows in its place. */
function shownOf(views:readonly ControlView[]):unknown[] {
	return views.map(({ control, value, shown, isReadOnly, rows, slot }) => [control.kind, control.name, value, shown, isReadOnly, slot, rows && shownOf(rows)]);
}

/** Milliseconds the talk key is held before the page asks for a microphone it was not yet let use: a long press, never a tap. */
const LONG_PRESS_MS = 500;
/** What the player is told of a talk the browser could not read as sound, in the words the library uses for a clip with no speech. */
const NO_WORDS = 'no words were heard';

export class Session extends Component {
	public hud!:HudUI;
	public director!:GameHost;
	public scene!:Scene;
	public pose!:PlayerPose;
	public slot!:SaveSlot;
	/** Testing (the `scrub` command): seconds the game runs before it holds still; 0 holds it, null runs freely. */
	public scrub:number | null = null;
	private _unbindControl = ():void => undefined;
	private _unwatchPrefs = ():void => undefined;
	private _unwatchSpeech = ():void => undefined;
	/** Whether a bench ran last frame: one sets the shared model up its own way, so play's settings come back after. */
	private _benching = false;
	/** What the screen's panels showed when last drawn ({@link shownOf}), so they are handed to the HUD only once they change. */
	private _screenKey = '';
	/** Which of the scene's heroes the player plays, or plays next out of camera mode. */
	private _hero = 0;
	private readonly _microphone = new Microphone();
	/** The talk key held with nothing typed: since when, and the wait before the microphone is asked for. */
	private _talkKey:{ since:number; timer:number } | undefined;

	public override awake():void {
		this.gameObject.world?.renderer?.canvas.addEventListener('click', this._onClick);
		this._unwatchPrefs = watchPrefs((next, prev) => {
			this.applyPrefs(next, prev);
		});
		// A speech model downloaded, or the Llama app's server answering with one, is taken up at once.
		this._unwatchSpeech = watchSpeech(() => this.director.arc && addModels(this.director.arc, prefs()));
		this._unbindControl = bindArcControl(this);
	}

	public override onDestroy():void {
		this.gameObject.world?.renderer?.canvas.removeEventListener('click', this._onClick);
		this.director.dispose();
		// The next game knows only the game's own items.
		forgetMadeDefs();
		this._unwatchPrefs();
		this._unwatchSpeech();
		this._unbindControl();
		// A scene left mid-talk leaves no microphone open and no talk waiting to start.
		window.clearTimeout(this._talkKey?.timer);
		this._talkKey = undefined;
		void this.dropTalking();
	}

	/** Starts the scene built: prefs from the URL, then the save (Load), the last pose or the spawn, then the URL's `view` and `zoom`. */
	public boot():void {
		// Read the shot before any pref change rewrites the URL with the spawn pose.
		const shot = readURLView();
		const flags = readURLFlags();
		// A scene that says how the player starts starts that way every time, at its spawn: no last pose, whatever the URL's flag.
		const mode = this.scene.player?.mode;
		setPrefs(flagsFromURL(mode ? { ...flags, player: mode } : flags));
		this.hud.nextHero = '';
		this.applyPrefs(prefs());
		this.pose.home = this.pose.read();
		if (!this.slot.boot() && this.hud.bootFrom === 'pose' && !mode) {
			this.pose.applyLast();
		}
		this.followPlayed();
		this.hud.bootFrom = 'pose';
		this.pose.snapTo(shot);
		const { zoom } = readURLCamera();
		const cam = this.gameObject.world?.findByID('MainCamera')?.getComponent(CameraRig);
		if (cam && zoom !== undefined) {
			cam.distance = clamp(zoom, cam.minDistance, cam.maxDistance);
		}
		// It starts on whoever the player plays, not on its way there.
		cam?.snap();
		this.gameObject.getComponent(ChunkStreamer)?.stream();
		this.hud.menuOpen = false;
		this.hud.minimapFollow = this.scene.minimapFollow !== false;
		this.hud.minimapSpan = this.scene.minimapSpan ?? 1;
		this.hud.canSetHour = this.scene.canSetHour === true;
		this.hud.agent = this.scene.agentChat ?? '';
		this.hud.starters = this.scene.starters ?? [];
		if (this.hud.starters.length > 0) {
			this.openSay();
		}
		this.hud.board = null;
		this.hud.controls = null;
		const world = this.gameObject.world;
		if (world) {
			world.readBoard = (id) => {
				this.hud.board = world.questsOn(id);
			};
			world.openControls = (thing) => {
				this.hud.controls = { thing, rows: world.controlsOn(thing) };
			};
		}
		this.pose.persist();
		this.pose.syncURL();
	}

	/** The player takes `quest` from the board it reads, and is told what came of it. */
	public takeQuest(quest:string):void {
		const world = this.gameObject.world;
		world?.enact(`take_quest(${JSON.stringify(quest)})`).then(({ status, reason }) => world.setMessage(reason ?? (status === 'ok' ? `You took ${spaced(quest)}` : status)), (err:Error) => world.setMessage(err.message));
	}

	/** The player works control `control` of panel `panel` (a thing's, or one on the screen) by hand: a value set `to`, else a button pressed; told what came of it, if anything. */
	public operate(panel:string, control:string, to?:JsonValue):void {
		const world = this.gameObject.world;
		world?.useControl(panel, control, to).then((said) => {
			if (said) {
				world.setMessage(said);
			}
		}, (err:Error) => world.setMessage(err.message));
	}

	/** The player sets the scene's day to `hour` on its dial, where the scene lets them. */
	public setHour(hour:number):void {
		if (this.scene.canSetHour) {
			this.gameObject.getComponent(SkyClock)?.setHour(hour);
		}
	}

	/** The player starts or stops the scene's day going round, where the scene lets them. */
	public toggleDay():void {
		const clock = this.gameObject.getComponent(SkyClock);
		if (!this.scene.canSetHour || !clock) {
			return;
		}
		if (clock.isRunning) {
			clock.pause();
		}
		else {
			clock.play();
		}
	}

	/** The open panel as its thing's controls stand now, whoever changed them. */
	private syncControls(world:DemoWorld):void {
		const open = this.hud.controls;
		if (!open) {
			return;
		}
		const rows = world.controlsOn(open.thing);
		if (JSON.stringify(shownOf(rows)) !== JSON.stringify(shownOf(open.rows))) {
			this.hud.controls = { thing: open.thing, rows };
		}
	}

	/** The panels on the player's screen as they stand now, whoever changed them. */
	private syncScreen(world:DemoWorld):void {
		const panels = world.screenPanels();
		const key = JSON.stringify(panels.map(({ panel, rows, slot }) => [panel.name, panel.at, slot, shownOf(rows)]));
		if (key !== this._screenKey) {
			this._screenKey = key;
			this.hud.screen = panels;
		}
	}

	/** Boots a fresh Game from the scene's save (false, with a notice, when it has none) or at its spawn. */
	public reboot(from:'save' | 'spawn'):boolean {
		if (from === 'save' && !readSave(this.scene.id)) {
			this.hud.menuNotice = 'No save';
			return false;
		}
		this.hud.bootFrom = from;
		this.hud.boots += 1;
		return true;
	}

	/** Runs every frame, including while the menu pauses simulation. */
	public poll():void {
		const world = this.gameObject.world;
		if (!world) {
			return;
		}
		// A bench holds the model while it runs, and a model picked anew is not ready yet: NPCs hold until it is. The `ai` setting is untouched.
		const benching = this.hud.benchRunning || quickBenchRunning();
		world.arcDirectorOn = prefs().ai && !benching && !isSwitchingMinds();
		if (this._benching && !benching && this.director.arc) {
			addModels(this.director.arc, prefs());
		}
		this._benching = benching;
		if (this.hud.menuOpen) {
			world.input.releaseLock();
		}
		else if (this.hud.sayOpen) {
			this.patchSayCatalog();
		}
		else if (!this.hud.guideOpen && TALK_KEY.codes.some((code) => world.input.pressed(code))) {
			// With speech, the box opens as the key comes up, a tap; held, the player speaks instead.
			if (this.hud.micReady) {
				this.pressTalkKey();
			}
			else {
				this.openSay();
			}
		}
		// Pressed outside the box, the key is let go of once none is held: on its key-up, or unseen as the window lost focus,
		// which does not open the box. In the box, the box sees it go (`HudSay`).
		if (this._talkKey && !this.hud.sayOpen && !TALK_KEY.codes.some((code) => world.input.key(code))) {
			const isKeyUp = TALK_KEY.codes.some((code) => world.input.released(code));
			if (this.releaseTalkKey() === 'tap' && isKeyUp) {
				this.openSay();
			}
		}
		const guiding = (this.hud.guideOpen || !!this.hud.board) && !this.hud.menuOpen;
		if (guiding) {
			world.input.releaseLock();
		}
		world.sayOpen = this.hud.sayOpen || guiding;
		this.hud.micReady = Microphone.isSupported && !!this.director.arc?.getSTT()?.isAvailable;
		this.hud.micLevel = this.hud.micPhase === 'listening' ? this._microphone.level : 0;
		this.syncControls(world);
		this.syncScreen(world);
		this.hudKeys();
	}

	/** Opens the say box and the chat over it. */
	public openSay():void {
		const world = this.gameObject.world;
		if (!world) {
			return;
		}
		this.hud.sayOpen = true;
		world.sayOpen = true;
		this.patchSayCatalog();
		world.input.keys.clear();
		world.input.releaseLock();
		this.hud.chatOpen = true;
	}

	/** Takes the hotbar's `index`th item in hand, or puts it back. */
	public toggleItem(index:number):void {
		this.gameObject.world?.player?.getComponent(PlayerInput)?.toggleItem(index);
	}

	public say(spoken:string):void {
		this.hud.sayOpen = false;
		this.hud.starters = [];
		if (spoken.trim() && !this.scene.player?.mode) {
			setPrefs({ player: 'participant' });
		}
		playerSay(this.director, spoken);
	}

	/** Whether the player is speaking aloud, or may be: from the moment the microphone is asked to open until it stops recording. */
	public get isTalking():boolean {
		return this.hud.micOn;
	}

	/**
	 * Starts recording the player, where the scene writes down speech, with a tick the moment it listens, since the
	 * microphone takes a moment to open and words said before then are not heard; says why not when the browser cannot record.
	 */
	public async startTalking():Promise<void> {
		if (!this.hud.micReady || this.hud.micOn) {
			return;
		}
		this.hud.micOn = true;
		this.hud.micPhase = 'opening';
		await this._microphone.start().then(
			() => {
				if (this.hud.micOn) {
					this.hud.micPhase = 'listening';
					this.gameObject.world?.audio.playSfx(SFX.listening);
				}
			},
			(err:unknown) => {
				this.hud.micOn = false;
				this.hud.micPhase = '';
				this.gameObject.world?.setMessage(`The microphone did not start: ${err instanceof Error ? err.message : String(err)}`);
			},
		);
	}

	/**
	 * The talk key went down with nothing typed: where the player already let the page use the microphone it records at
	 * once, so no first word is lost; where the browser would ask, it asks only once the key was held {@link LONG_PRESS_MS},
	 * so a tap never brings up the browser's question.
	 */
	public pressTalkKey():void {
		if (this._talkKey) {
			return;
		}
		const held = { since: performance.now(), timer: 0 };
		this._talkKey = held;
		void Microphone.isAllowed().then((allowed) => {
			if (this._talkKey !== held) {
				return;
			}
			if (allowed) {
				void this.startTalking();
				return;
			}
			held.timer = window.setTimeout(() => this._talkKey === held && void this.startTalking(), LONG_PRESS_MS);
		});
	}

	/**
	 * The talk key came up: held, what was said is said; tapped, or let go before recording began, the clip is dropped and
	 * the key does what a tap does, which the caller does on `tap`.
	 */
	public releaseTalkKey():'tap' | 'spoke' {
		const held = this._talkKey;
		this._talkKey = undefined;
		window.clearTimeout(held?.timer);
		if (!held || !this.hud.micOn || performance.now() - held.since < TALK_KEY.tapMs) {
			void this.dropTalking();
			return 'tap';
		}
		void this.stopTalking();
		return 'spoke';
	}

	/** Stops recording and drops what was recorded. */
	private async dropTalking():Promise<void> {
		this.hud.micOn = false;
		this.hud.micPhase = '';
		await this._microphone.stop().catch(() => undefined);
	}

	/** Stops recording, and says what the player said as a typed line is said, showing it is being written down meanwhile. */
	public async stopTalking():Promise<void> {
		this.hud.micOn = false;
		this.hud.micPhase = 'hearing';
		try {
			const clip = await this._microphone.stop().then((recorded) => ({ recorded }), () => undefined);
			if (!clip) {
				// A clip too short to read as sound is no words, as one too short to write down is.
				this.gameObject.world?.setMessage(NO_WORDS);
				return;
			}
			if (!clip.recorded) {
				return;
			}
			if (!this.scene.player?.mode) {
				setPrefs({ player: 'participant' });
			}
			await playerSpoke(this.director, clip.recorded);
		}
		finally {
			if (this.hud.micPhase === 'hearing') {
				this.hud.micPhase = '';
			}
		}
	}

	/** Has the gamemaster of the scene's `agentChat` stop: its thought, and what it was doing. */
	public stopAgent():void {
		const arc = this.director.arc;
		arc?.gamemaster(this.hud.agent)?.mind.abortThought();
		arc?.abortArc(this.hud.agent);
	}

	/** Takes back what the gamemaster made for the player's last request, stopping it first. */
	public undo():void {
		this.director.arc?.getWorldbuilding()?.undo();
	}

	public applyPlayerKind():void {
		const kind = resolvePlayerKind(this.hud.playerKind);
		setPrefs({ playerKind: kind });
		this.hud.menuNotice = spaced(kind);
	}

	public resetInferStats():void {
		this.director.arc?.models.resetInferStats();
	}

	public async dumpNPCMaps():Promise<void> {
		const n = await dumpLookMaps(this.director);
		this.hud.menuOpen = false;
		this.hud.aiLogOpen = true;
		setPrefs({ aiLogFull: true });
		this.gameObject.world?.input.releaseLock();
		this.hud.menuNotice = n > 0 ? `Logged ${n} NPC maps` : 'No NPC maps';
	}

	public onMenuOpened():void {
		this.hud.menuNotice = '';
		this.pose.persist();
		this.gameObject.world?.input.releaseLock();
		this.hud.playerKinds = characterOptions();
		const liveKind = this.gameObject.world?.player?.getComponent(DemoMeshRenderer)?.meshID;
		this.hud.playerKind = resolvePlayerKind(liveKind || this.hud.playerKind || prefs().playerKind);
	}

	public onMenuClosed():void {
		this.gameObject.world?.renderer?.canvas.focus();
		this.gameObject.world?.input.requestLock();
	}

	/** No `prev` applies everything; otherwise only what changed reaches ArcDirector and the character. */
	private applyPrefs(next:Prefs, prev?:Prefs):void {
		const changed = (key:keyof Prefs):boolean => !prev || prev[key] !== next[key];
		this.director.arc
			?.if(([...LOAD_PREFS, 'inference', 'model', 'browserModel', 'batchThoughts', 'reasoningBudget', 'reasoningEffort', 'temperature', 'decisionModel', 'hears', 'speaks', 'hearsModel', 'speaksModel', 'customServers'] as const).some((key) => changed(key)), (d) => addModels(d, next))
			.if(changed('arcFormat'), (d) => d.withMind({ arcFormat: next.arcFormat }))
			.if(changed('language'), (d) => d.withMind({ language: next.language }))
			.if(changed('systemOne'), (d) => d.models.withDefaultSystemOne(defaultSystemOne(next.systemOne)));
		if (prev && next.ai && changed('ai')) {
			this.director.connect();
		}
		if (next.playerKind && changed('playerKind')) {
			this.applyPlayerKindToBody(next.playerKind);
		}
		const world = this.gameObject.world;
		if (world) {
			world.playerImperceptible = next.player !== 'participant';
		}
		if (changed('player')) {
			this.applyPlayerMode(next.player, prev?.player);
		}
		if (changed('player') || changed('ai')) {
			this.pose.syncURL();
		}
	}

	private patchSayCatalog():void {
		const cat = playerSayCatalog(this.director);
		this.hud.sayPeers = cat.peers;
		this.hud.sayItems = cat.items;
		this.hud.sayOffers = cat.offers;
		this.hud.sayNotes = cat.notes;
	}

	private hudKeys():void {
		const world = this.gameObject.world;
		if (!world) {
			return;
		}
		if (this.hud.guideOpen || this.hud.board) {
			if (world.input.pressed('Escape')) {
				this.hud.guideOpen = false;
				this.hud.board = null;
			}
			return;
		}
		if (!this.hud.sayOpen && world.input.pressed('KeyC')) {
			this.toggleChat();
		}
		if (!this.hud.sayOpen && world.input.pressed('Tab') && this.scene.heroes) {
			this.playNextHero();
		}
		if (!this.hud.sayOpen && world.input.pressed('KeyV')) {
			// Where the player is one of the scene's heroes, an observer is no one: V steps between a hero and the camera.
			const modes:readonly PlayerMode[] = this.scene.heroes ? PLAYER_MODES.filter((mode) => mode !== 'observer') : PLAYER_MODES;
			setPrefs({ player: modes[(modes.indexOf(prefs().player) + 1) % modes.length] });
		}
		if (!this.hud.sayOpen && world.input.pressed('KeyO')) {
			this.reboot('spawn');
		}
		if (!this.hud.sayOpen && world.input.pressed('Backquote')) {
			this.hud.aiLogOpen = !this.hud.aiLogOpen;
			if (this.hud.aiLogOpen) {
				world.input.releaseLock();
			}
		}
		if (this.hud.menuOpen && world.input.pressed('Escape')) {
			this.hud.menuOpen = false;
			return;
		}
		if (
			this.hud.aiLogOpen
			&& !this.hud.sayOpen
			&& world.input.pressed('Escape')
		) {
			this.hud.aiLogOpen = false;
		}
	}

	private toggleChat():void {
		this.hud.chatOpen = !this.hud.chatOpen;
		if (this.hud.chatOpen) {
			this.gameObject.world?.input.releaseLock();
		}
	}

	private readonly _onClick = ():void => {
		if (this.hud.sayOpen || this.hud.menuOpen || this.hud.guideOpen || this.hud.board) {
			return;
		}
		this.gameObject.world?.player?.getComponent(PlayerPilot)?.interrupt();
		this.gameObject.world?.renderer?.canvas.focus();
		this.gameObject.world?.input.requestLock();
		void this.gameObject.world?.audio.resume();
	};

	private applyPlayerKindToBody(kind:string):void {
		const resolved = resolvePlayerKind(kind);
		this.hud.playerKind = resolved;
		// A scene's heroes keep their own looks.
		if (this.scene.heroes) {
			return;
		}
		const player = this.gameObject.world?.player;
		const mesh = player?.getComponent(DemoMeshRenderer);
		if (mesh) {
			mesh.meshID = resolved;
		}
		const look = player?.getComponent(Appearance);
		if (look) {
			look.height = characterModel(resolved)?.height ?? look.height;
		}
	}

	/** The player's body coming or going, as `fx` shows it, with its sound. */
	private showBody(fx:typeof bodyArrives, sound:SfxName):void {
		const world = this.gameObject.world;
		const player = world?.player;
		if (!world?.renderer || !player) {
			return;
		}
		fx(world.native, stanceOf(player), player.getComponent(DemoMeshRenderer)?.mesh ?? null);
		cueAtPoint(world, sound, player.transform.position);
	}

	/**
	 * Who the player is in `mode`: in a scene with heroes, the hero it plays, or a camera with no body where it stood;
	 * elsewhere its own body, there or, as a camera, not. `was` is the mode before, to show the body come or go.
	 */
	private applyPlayerMode(mode:PlayerMode, was?:PlayerMode):void {
		if (this.scene.heroes) {
			this.playHero(mode);
			return;
		}
		const player = this.gameObject.world?.player;
		if (!player) {
			return;
		}
		if (was && was !== 'camera' && mode === 'camera') {
			this.showBody(bodyLeaves, 'fizzle');
		}
		if (mode === 'camera') {
			player.getOrAddComponent(Bodiless);
		}
		else {
			player.removeComponent(Bodiless);
		}
		if (was === 'camera' && mode !== 'camera') {
			this.showBody(bodyArrives, 'healLand');
		}
	}

	/** Plays the scene's hero (`_hero`), or as a camera, the bodiless player, brought to where the hero stands. */
	private playHero(mode:PlayerMode):void {
		const world = this.gameObject.world;
		const heroes = this.scene.heroes ?? [];
		const hero = world?.findByID(heroes[this._hero] ?? '');
		const free = world?.findByID('Player');
		if (!world || !hero || !free) {
			return;
		}
		free.getOrAddComponent(Bodiless);
		const isCamera = mode === 'camera';
		if (isCamera && world.player === hero) {
			const { x, y, z } = hero.transform.position;
			Object.assign(free.transform.position, { x, y, z });
			free.transform.yaw = hero.transform.yaw;
		}
		playAs(this.director, isCamera ? free : hero);
		this.hud.nextHero = heroes[isCamera ? this._hero : (this._hero + 1) % heroes.length] ?? '';
	}

	/** Tab goes on from the hero played now, which a loaded save may have changed. */
	private followPlayed():void {
		const heroes = this.scene.heroes ?? [];
		const at = heroes.indexOf(this.gameObject.world?.player?.id ?? '');
		if (at >= 0) {
			this._hero = at;
			this.hud.nextHero = heroes[(at + 1) % heroes.length]!;
		}
	}

	/** Tab: the next of the scene's heroes, or out of camera mode, the hero played last. */
	private playNextHero():void {
		if (prefs().player === 'camera') {
			setPrefs({ player: 'participant' });
			return;
		}
		this._hero = (this._hero + 1) % (this.scene.heroes?.length ?? 1);
		this.playHero(prefs().player);
	}
}

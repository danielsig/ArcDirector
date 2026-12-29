import { MeshRenderer, type GameObject } from '@arc-director/kindling';
import { SpeechQueue } from './SpeechQueue';
import { ThoughtShow } from './ThoughtShow';
import type { StageView } from './ArenaSim';
import {
	showNamingText,
	ArcDirector,
	BrowserProvider,
	EchoHandling,
	parseArc,
	type Arc,
	type ArcResult,
	type Character,
	type Collective,
	type HttpConfig,
	type JsonValue,
	type Mind,
	type ModelSpec,
	type RegionSpec,
	type Sampling,
	type SpeechUtterance,
	type VoicedLine,
} from 'arc-director';
import { characterModel } from '../render/character-models';
import { uniq } from 'arc-director/utils';
import { PlayerPilot } from '../characters/PlayerPilot';
import { Reading } from '../characters/Reading';
import { Seated } from '../characters/Seated';
import { Belly } from '../engine/Belly';
import {
	Celebrating,
	Named,
	Companion,
	HearOnly,
	idOf,
} from '../engine/components';
import type { DemoWorld } from '../engine/demo-world';
import { mindsOf, type Scene } from '../scenes/scene';
import type { HudAiLogEntry, HudChatLine } from '../ui/hud-model';
import type { AiLogRun } from '@arc-director/control';
import { prefs, setPrefs, type Prefs, type ServerProtocol } from '../prefs';
import { PLAYER_VOICE, stockVoice, voiceIn } from './speech-voices';
import { HEARING, serverHearing } from './server-hearing';
import { aiLogRun, pushLog } from './ai-log-sink';
import { talkFace, SPEECH_LIFE } from './talk-attend';
import { drawMap, landSize, type BuiltLand } from './map-view';
import { SCREENSHOT_ARGS, shootWorld } from './screenshot';
import type { SceneHooks } from './game-types';
import { findObject, isLiving } from './names';
import { scanWorld } from './watch-queries';
import { lookWorld, followedCarry, noticeOf } from './perception';
import type { RoomDef } from '../world/spawn';
import { emoteHost } from './emote-host';
import { playerKit, verbGate } from './game-verbs';
import { SitDownFeature } from './SitDownFeature';
import { addHurt, addRevive, onStruck } from './fight-verbs';
import { gameWorld } from './game-world';
import { getDef } from '../items/defs';
import { itemID } from '../items/instance';
import { draughtBehaviors } from '../items/potion';
import { toolHelp } from '../kit/deposits/deposits';
import { SKALDIC_LAYA, menuCustomServers, menuLMStudio, menuLlama, menuModels, menuSpeech, queuesOrders, showDownload, thinksInBrowser, type SamplingSource } from './inference';
import { HOSTED, defaultSystemOne } from './hosted';
import { isRival } from './fight';
import { weatherSense } from './weather';
import {
	addressedLine,
	inTalkRange,
	markRequest,
	talkOthers,
	talkNames,
	onSpoke,
	noteAct,
} from './player-talk';

export type { SceneHooks };

const ARC_RETRY_CAP = 1;

/** How a server the player added joins a director, by the protocol it speaks. */
const ADD_SERVER:{ readonly [protocol in ServerProtocol]:<T>(director:ArcDirector<T>, config:HttpConfig)=>ArcDirector<T> } = {
	openai: (director, config) => director.addHttp(config),
	lmstudio: (director, config) => director.addLMStudio(config),
	ollama: (director, config) => director.addOllama(config),
};
const HUNGRY = 'hungry';
const FULL = 'full';

/**
 * The menu's models ({@link menuModels}) and speech models ({@link menuSpeech}), again on each change, as their roles
 * move between LM Studio, a llama.cpp server and the browser. In the browser, the one model on the GPU answers as many
 * thoughts at once as parallel thinkers allows, and adding it starts its download. Minds are offered queued orders when
 * the model is big enough.
 */
export function addModels<TEntity>(director:ArcDirector<TEntity>, p:Prefs = prefs(), sampling:SamplingSource = 'menu'):ArcDirector<TEntity> {
	const models = menuModels(p, sampling);
	const speech = menuSpeech(p);
	const llama = menuLlama(p, sampling);
	const besideServer = { ...models.local.id === SKALDIC_LAYA.model ? { local: models.local } : {}, ...speech.browser };
	director.if(thinksInBrowser(p),
		d => {
			// A loading bar over the game while it downloads (with Cancel), as well as the picker's.
			showDownload(p.browserModel, BrowserProvider.shared.download(p.browserModel));
			d.addWllama({ models: { ...models, ...speech.browser } });
		},
		d => d
			.if(p.inference === 'lmstudio', (l) => l.addProvider(menuLMStudio(p, sampling)))
			// Skaldic Laya and the speech models run in the browser beside the server.
			.if(Object.keys(besideServer).length > 0 || !!d.getWllama(), (l) => l.addWllama({ models: besideServer }))
	)
		// The Llama app's server holds the minds' roles while they think on it, and none once they no longer do; it speaks
		// wherever they think, and hears on an engine of its own ({@link serverHearing}).
		.if(Object.keys(llama.models ?? {}).length > 0 || !!director.getLlamaCPP(llama.name), (d) => d.addLlamaCPP(llama))
		.if(!!speech.hearing || !!director.getSpeechEngine(HEARING), (d) => d.addSpeechEngine(serverHearing(llama.baseURL!, speech.hearing)))
		.withMind({ offerAppendedCommands: queuesOrders(models.main.id) });
	// Each server the player added is its own provider, holding the minds' roles while they think on it.
	for (const { protocol, config } of menuCustomServers(p, sampling)) {
		if (Object.keys(config.models ?? {}).length > 0 || director.getProvider(config.name!)) {
			ADD_SERVER[protocol](director, config);
		}
	}
	// The speech models are on disk: they load now, and their tabs in the menu show it.
	for (const { id } of Object.values(speech.browser)) {
		showDownload(id!, BrowserProvider.speechEngine(id!).download(id!));
	}
	return director;
}

/**
 * How the game's minds think, whatever world they are in: the menu's models (LM Studio's or the browser's), its arc
 * format, and repairs. Play and the arc bench share it; a bench samples as each model's makers say, with its own settings over theirs.
 */
export function addReasoning<TEntity>(director:ArcDirector<TEntity>, p:Prefs = prefs(), sampling:SamplingSource = 'menu'):ArcDirector<TEntity> {
	return addModels(director, p, sampling)
		.withMind({ arcFormat: p.arcFormat, repairRetries: ARC_RETRY_CAP, repairPerStep: true, repairUnknownFields: true });
}

/**
 * xAI's server for `addHttp`, through the dev server's `/xai` proxy, which adds the key (`HOSTED.xai`). Its models
 * reason before every answer, at length, so they get room for it.
 */
export const XAI = { name: 'xai', baseURL: '/xai', timeoutMs: 600_000, maxTokens: 16384, enableReasoning: true };

/** As {@link addReasoning}, with xAI's `id` as every model, sampling with `sampling` over its own, as the benches set it beside the local ones. */
export function addXAIReasoning<TEntity>(director:ArcDirector<TEntity>, id:string, p:Prefs = prefs(), sampling:Sampling = {}):ArcDirector<TEntity> {
	const main:ModelSpec = { id, reasoning: true, sampling, maxParallel: p.maxParallel || undefined, batchWait: p.batchThoughts ? 5 : 0 };
	return director
		.addHttp({ ...XAI, models: { main, quick: { ...main, reasoning: false }, local: { ...main, reasoning: false } } })
		.withMind({ arcFormat: p.arcFormat, repairRetries: ARC_RETRY_CAP, repairPerStep: true, repairUnknownFields: true });
}

/** Each room as regions: its `memory` for everyone in it, and each of its `memories` for that one character. */
function roomRegions(rooms:RoomDef[]):{ [region:string]:RegionSpec<GameObject> } {
	return Object.fromEntries(rooms.flatMap((room):[string, RegionSpec<GameObject>][] => {
		const theirs = Object.entries(room.memories ?? {}).map(([id, memory]):[string, RegionSpec<GameObject>] => [`${room.name}:${id}`, { on: room.name, who: (body, runner) => runner.id === id, memory }]);
		return room.memory ? [[room.name, { on: room.name, memory: room.memory }], ...theirs] : theirs;
	}));
}

/**
 * What every scene keeps as it runs, saved with the game: whether it is won, and in a scene with heroes, whom the player
 * plays (`playAs`). Each scene adds its own fields.
 */
export type SceneState = { bargainDone:boolean; played?:string };

export class GameHost {
	public readonly world:DemoWorld;
	/** Bubbles and voices, one speaker at a time. */
	public readonly speech:SpeechQueue;
	public readonly scene:Scene;
	public readonly hooks:SceneHooks<GameHost>;
	public arc:ArcDirector<GameObject> | null = null;
	public readonly doorOpen = new Map<string, boolean>();
	public readonly chestOpen = new Map<string, boolean>();
	public readonly labels = new Map<string, { text:string; until:number }>();
	/** What a scene that builds has laid and built on its land (`DemoWorldbuilding.getBuiltLand`). Its maps draw it. */
	public builtLand:()=>BuiltLand = () => ({ laid: [], underWall: () => undefined });
	/** The trial stage playing now, from above, in a scene that tries what it builds (`ArenaSim.getView`). */
	public stageView:()=>StageView | undefined = () => undefined;
	/** What minds do as they think, on show. */
	public readonly thoughts:ThoughtShow;
	public logSeq = 0;
	public readonly chat:HudChatLine[];
	public readonly log:HudAiLogEntry[];
	/** This game's run of the AI log: a restart or a new scene logs to a new file, and the last stays whole. */
	public readonly logRun:AiLogRun;
	private readonly _sceneState:SceneState = { bargainDone: false };
	private _disposed = false;

	constructor(
		world:DemoWorld,
		chat:HudChatLine[],
		log:HudAiLogEntry[],
		scene:Scene,
	) {
		this.world = world;
		world.struck = (blow) => onStruck(this, blow);
		world.caught = (character, name) => this.caught(character, name);
		world.canSeeInventoryOf = (viewer, holder) => !!this.arc?.getWorldVerbs()?.canSeeInventoryOf(idOf(viewer), idOf(holder));
		world.itemStateNow = (defID, state) => this.arc?.getItemBehaviors()?.stateNow(itemID(getDef(defID)), state) ?? state ?? {};
		world.questsOn = (id) => this.arc?.getQuests()?.postedOn(id) ?? [];
		world.controlsOn = (id) => this.arc?.getControls()?.getView(id, world.player && idOf(world.player))?.rows ?? [];
		world.screenPanels = () => (world.player ? this.arc?.getControls()?.getScreen(idOf(world.player)) ?? [] : []);
		world.useControl = (id, control, to) => this.useControl(id, control, to);
		world.holdControl = (id, control, to) => {
			const made = world.player && this.arc?.getControls()?.use(id, control, to, idOf(world.player));
			return made && !made.ok ? showNamingText(made.reason ?? 'refused') : undefined;
		};
		world.releaseControl = (id, control) => world.player && this.arc?.getControls()?.release(id, control, idOf(world.player));
		world.reportStep = (character, verb, args) => this.arc?.reportStep(idOf(character), { verb, args: { ...args } });
		world.enact = async (arc) => {
			const result = await this.enactPlayer(arc);
			return { ...result, reason: result.reason && showNamingText(result.reason) };
		};
		this.chat = chat;
		this.speech = new SpeechQueue(world, () => !!this.arc?.models.canSpeak());
		this.thoughts = new ThoughtShow(world, () => this.hooks.goals?.(this), (id) => this.arc?.collective(id)?.characters, (id) => !!this.arc?.gamemaster(id));
		this.log = log;
		this.scene = scene;
		this.hooks = scene.hooks ?? {};
		// A new game starts with no chat and no AI log on show.
		this.chat.length = 0;
		this.log.length = 0;
		this.logRun = aiLogRun(scene.id);
	}

	public configure(director:ArcDirector<GameObject>):ArcDirector<GameObject> {
		// Both System Ones, named as the menu names them; the menu picks the default, a scene may assign either. Jev
		// only with its key on the dev server (`HOSTED`).
		addReasoning(director).if(HOSTED.jev, (d) => d.addJev());
		director.models.withDefaultSystemOne(defaultSystemOne(prefs().systemOne));
		director
			.addRegions(roomRegions(this.scene.rooms ?? []))
			// A gamemaster lays the screen out in words, and its model, asked for that alone, writes the SVG.
			.withControls({ layoutWriter: {} })
			// Events, watches and an arc's end wake a mind; a rethink only one whose program has little impact (`rethinkingThreshold`: idle, following, waiting).
			.withMind({ currency: 'gold', rethinkInterval: 30 })
			.withPriorityMindQueue({
				mayThink: (ctx) => {
					if (this.hooks.mayThink?.(this, ctx.mindID, ctx.reason) === false) {
						return false;
					}
					// A gamemaster has no body to be asleep or fallen.
					if (this.arc?.gamemaster(ctx.mindID)) {
						return true;
					}
					const collective = this.arc?.collective(ctx.mindID);
					if (collective) {
						return collective.characters.some((c) => isLiving(findObject(this.world, c.id)));
					}
					const go = this.world.findByID(ctx.mindID) ?? findObject(this.world, ctx.mindID);
					// Nor does a sleeper think, until it wakes.
					if (!isLiving(go) || go?.getComponent(Seated)?.asleep) {
						return false;
					}
					// With a book open, only a watch or an event calls it away.
					return ctx.reason !== 'rethink' || !go?.getComponent(Reading)?.active;
				},
			})
			.withVerbs((v) => addRevive(addHurt(v.addStock().addStockCollective(), this), this).withGate(verbGate(this)))
			// What each tool gathers from, on its line in its holder's carrying list, and the draughts' sips.
			.withItemBehaviors({ ...toolHelp(), ...draughtBehaviors() })
			.withRequirements(this.scene.requirements ?? [])
			.withWorld(gameWorld(this))
			.withSight({ look: (body, only, viewer) => lookWorld(body, this.scene.ambient, this, only, viewer), notice: noticeOf((id) => this.arc?.getControls()?.getPanel(id) !== undefined) })
			.withSenses((s) => s.add('followed', followedCarry).add('weather', weatherSense(this.world)))
			// Distances in meters.
			.withStringifiers({ unit: 'm' })
			// Hearing measures each line: its words to about 8 m, muffled farther or through a wall, drowned in a din.
			.withHearing({})
			.withTalk({
				inRange: (speakerID, listenerID) => inTalkRange(this.world, speakerID, listenerID),
				others: (speakerID) => talkOthers(this.world, speakerID),
				hears: (speakerID, listenerID) => this.mayHear(speakerID, listenerID),
				addresses: (speakerID, listenerID) => !this.rivals(speakerID, listenerID),
				names: (id) => talkNames(this, id),
				face: (who, toward) => talkFace(this.world, who, toward),
				onSpoke: (utterance) => onSpoke(this, utterance),
				// A line is voiced over its speaker's head; one with no body (a gamemaster's) is only written, and takes no time.
				lasts: (utterance) => (findObject(this.world, utterance.speakerID) ? SpeechQueue.secondsFor(utterance.text) : 0),
				rehear: SPEECH_LIFE,
				// The no-parrot refusal is written for a model, so neither the player nor a routine, which no model writes, is
				// ever shown it: both may repeat.
				repeats: (speakerID) => speakerID === this.world.player?.id || !!this.arc?.character(speakerID)?.isOnRoutine,
				// A routine's street cry said again to the same ears is left unsaid without failing, so its loop goes on.
				echoes: (speakerID) => (this.arc?.character(speakerID)?.isOnRoutine ? EchoHandling.Skip : EchoHandling.Repair),
			})
			// A line the player speaks is addressed as a typed one is, and heard in the language the menu picked (the minds').
			.withSTT({
				transcribed: (line) => {
					const { text, to } = addressedLine(this, line.speakerID, line.text);
					markRequest(this, to);
					return { ...line, text, ...to === undefined ? {} : { to } };
				},
			})
			// A group says a dozen lines at once, and each waits its turn to be heard anyway: every one gets its voice.
			.withTTS({ voice: (line, voiced) => this.voiceOf(line, voiced), maxPending: 24 })
			.withEmotes(emoteHost(this))
			// Whoever waits by a free seat sits on it.
			.addFeature(new SitDownFeature(this))
			.withMap({ draw: (who, view) => drawMap(this.world, who, view, this.builtLand()), far: () => landSize(this.world) })
			// A picture of the world as drawn, for a mind or judge whose kit or `tools` name it.
			.withScreenshot({ shoot: shootWorld(this.world), args: SCREENSHOT_ARGS })
			.withKnowledge({ pages: () => this.scene.knowledge })
			.onAbortArc(this.abortArc)
			.onLog((entry) => pushLog(this, entry.name, entry.message, entry))
			.onStep((call, result) => noteAct(this, call, result))
			.onThought(this.thoughts.handle)
			// Why each thought started, in the full log too, for whoever reads it over the control hub (`read_ai_log`).
			.onThought((event) => {
				if (event.kind === 'start' && event.why) {
					pushLog(this, event.who, `start · why: ${event.why}`);
				}
			});
		// The characters' minds of their own; the scene adds its collectives.
		Object.entries(mindsOf(this.scene.characters)).forEach(([id, spec]) => director.addCharacter(id, spec));
		return director;
	}

	/** Run on `director`, its scene's verbs registered: the player joins, for `enactPlayer`. No mind: its verbs reach no prompt, so it has the same in every scene, however few its minds are given. */
	public bind(director:ArcDirector<GameObject>):void {
		this.arc = director.addCharacter('Player', { tags: this.scene.player?.tags ?? [], kit: playerKit(director), speechVoice: PLAYER_VOICE });
		// A button the player pressed whose block fails once it runs: they are told why, as for a press refused at once.
		director.getControls()?.onBlockFailed(({ who, result }) => {
			if (this.world.player && who === idOf(this.world.player)) {
				this.world.setMessage(showNamingText(result.reason ?? result.status));
			}
		});
	}

	/** The player's character in the director: the body played now. */
	public get playerCharacter():Character<GameObject> | undefined {
		const body = this.world.player;
		return body && this.arc?.character(idOf(body));
	}

	/** The scene's state as it runs, `S` the scene's own fields (each optional until set). The save holds it whole. */
	public sceneState<S extends object = object>():SceneState & Partial<S> {
		return this._sceneState as SceneState & Partial<S>;
	}

	public abortArc = (id:string):void => {
		if (this._sceneState.bargainDone) {
			return;
		}
		(this.world.findByID(id) ?? findObject(this.world, id))?.getComponent(Celebrating)?.stop();
	};

	/**
	 * Once the scene and any save are in: give each voice its alias, and, while NPCs may think, ask for the model. The
	 * director keeps trying on its own every tick after a failure.
	 */
	public connect():void {
		const arc = this.arc;
		if (!arc) {
			return;
		}
		for (const mind of arc.minds()) {
			this.wireVoice(mind);
		}
		if (prefs().ai) {
			void arc.connect().then(
				() => setPrefs({ model: arc.getModel()?.id ?? '' }),
				() => this.world.setMessage('NPCs idle — start LM Studio on port 1234'),
			);
		}
	}

	/**
	 * Give the character that speaks for `mind` its role as an alias, and its AI. A solo mind with no character is removed;
	 * a collective stays, as its characters may come later (a pack out of the woods).
	 */
	public wireVoice(mind:Mind<GameObject>):void {
		// A gamemaster speaks with no body.
		if (this.arc?.gamemaster(mind.id)) {
			return;
		}
		const id = mind.thinkThread();
		const character = this.world.findByID(id) ?? findObject(this.world, id);
		if (!character) {
			if (this.arc?.collective(mind.id)) {
				return;
			}
			console.warn(`GameHost: no ${id}`);
			pushLog(this, 'GameHost', `no ${id} in the world`);
			this.arc?.removeCharacter(mind.id);
			return;
		}
		const named = character.getComponent(Named);
		const role = mind.voice.persona.identity.role;
		if (named && role) {
			named.aliases = uniq([...(named.aliases ?? []), role]);
		}
		if (character.getComponent(Companion)) {
			mind.settings.strategicInterval = 0;
		}
	}

	/** The player works control `control` of panel `id` (a thing's, or one on the screen) by hand: sets it `to` a value, else presses it. What came of it to tell: a refusal, or a press's outcome. */
	private async useControl(id:string, control:string, to?:JsonValue):Promise<string | undefined> {
		const controls = this.arc?.getControls();
		const player = this.world.player;
		if (!controls || !player) {
			return 'no director';
		}
		if (to !== undefined) {
			const made = controls.use(id, control, to, idOf(player));
			return made.ok ? undefined : showNamingText(made.reason ?? 'refused');
		}
		const pressed = await controls.press(id, control, idOf(player));
		return showNamingText(pressed.reason ?? pressed.status);
	}

	/** `character` landed a fish: everyone hears, and if it is the player, it says so. */
	private caught(character:GameObject, name:string):void {
		this.arc?.pushEvent({ kind: 'Caught', text: (who) => `${who(idOf(character))} caught ${name}`, tags: ['fish', name], major: false });
		if (character === this.world.player) {
			this.world.setMessage(`caught ${name}`);
		}
	}

	/** `hungry` or `full` among the traits of whoever has a belly, as it says. */
	private syncHunger():void {
		this.world.forEachComponent(Belly, (belly, go) => {
			const persona = this.arc?.character(idOf(go))?.persona;
			const state = belly.hungry ? HUNGRY : FULL;
			if (persona && !persona.identity.traits?.includes(state)) {
				persona.setIdentity({ traits: [...(persona.identity.traits ?? []).filter((trait) => trait !== HUNGRY && trait !== FULL), state] }, this.arc!.time);
			}
		});
	}

	public observe(dt = 0):void {
		this.speech.update();
		scanWorld(this);
		this.syncHunger();
		this.hooks.tick?.(this);
	}

	/** `dt` game seconds pass for the director; its minds think only where `isThinking` (the player's own steps go on either way). */
	public pulse(dt:number, isThinking = true):void {
		if (!this._disposed && this.arc) {
			this.arc.isThinking = isThinking;
			this.arc.tick(dt);
		}
	}

	/** Run one arc on the player character, Arc text or steps. Mind verbs are rejected; a canvas click aborts it. */
	public async enactPlayer(program:string | Arc):Promise<ArcResult> {
		const player = this.playerCharacter;
		const pilot = this.world.player?.getComponent(PlayerPilot);
		if (!player || !pilot) {
			throw new Error('ArcDirector is not running');
		}
		const arc = typeof program === 'string' ? parseArc(program, player.activeVerbs()) : program;
		const release = pilot.claim(() => player.replaceProgram());
		try {
			return await player.enact(arc);
		}
		finally {
			release();
		}
	}

	/** The character with id `id`, or one that answers to that name. */
	public characterOf(id:string):Character<GameObject> | undefined {
		const go = findObject(this.world, id);
		return this.arc?.character(id) ?? (go ? this.arc?.character(go.id) ?? this.arc?.character(idOf(go)) : undefined);
	}

	/** Whether `aID` and `bID` fight on rival sides. */
	private rivals(aID:string, bID:string):boolean {
		const [a, b] = [aID, bID].map((id) => findObject(this.world, id));
		return !!a && !!b && isRival(this, a, b);
	}

	/**
	 * The voice `line` is said in: the player and characters in hearing of the player's body speak while the menu says so,
	 * in their own voice or else a stock one for their model, as one of the language's; the rest, and beasts, babble. A
	 * line said into the microphone is never said again.
	 */
	private voiceOf(line:SpeechUtterance, voiced:VoicedLine):VoicedLine | undefined {
		if (prefs().voices !== 'spoken' || line.isSpoken || !this.hearsPlayer(line.speakerID)) {
			return undefined;
		}
		const model = characterModel(findObject(this.world, line.speakerID)?.getComponent(MeshRenderer)?.meshID ?? '');
		const voice = voiced.voice ?? (model && !model.beast ? stockVoice(line.speakerID, !!model.feminine) : undefined);
		return voice === undefined ? undefined : { ...voiced, voice: voiceIn(voice, prefs().language) };
	}

	/** Whether the player hears `speakerID` speak: their own lines, and those in talking range of the player's body. */
	private hearsPlayer(speakerID:string):boolean {
		const player = this.world.player;
		return !!player && (speakerID === idOf(player) || inTalkRange(this.world, idOf(player), speakerID));
	}

	private mayHear(speakerID:string, listenerID:string):boolean {
		const character = this.world.findByID(listenerID) ?? findObject(this.world, listenerID);
		if (character?.getComponent(Seated)?.asleep) {
			return false;
		}
		const only = character?.getComponent(HearOnly);
		if (!only) {
			return true;
		}
		return only.from.includes(speakerID);
	}

	public dispose():void {
		this._disposed = true;
		this.arc?.dispose();
	}
}

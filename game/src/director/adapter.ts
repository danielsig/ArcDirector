import { lookYaw } from '../characters/look-yaw';
import { GameObject, type XZ } from '@arc-director/kindling';
import { SpeechQueue } from './SpeechQueue';
import { ThoughtShow } from './ThoughtShow';
import type { StageView } from './ArenaSim';
import {
	showNamingText,
	ArcDirector,
	BrowserProvider,
	parseArc,
	type Arc,
	type ArcResult,
	type Character,
	type Collective,
	type KernelSource,
	type Mind,
	type ModelSpec,
	type RegionSpec,
} from 'arc-director';
import { uniq } from 'arc-director/utils';
import { NPCInput } from '../characters/NPCInput';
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
import { prefs, setPrefs, type Prefs } from '../prefs';
import { aiLogRun, pushLog } from './ai-log-sink';
import { talkFace, SPEECH_LIFE } from './talk-attend';
import { drawMap, landSize, type BuiltLand } from './map-view';
import { SCREENSHOT_ARGS, shootWorld } from './screenshot';
import type { CharacterCtx, SceneHooks } from './game-types';
import { findObject, isLiving } from './names';
import { EXPR_STRINGIFIERS, kernelsOf, scanWorld } from './kernels';
import { lookWorld, inventoryOf, followedCarry, NOTICE } from './perception';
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
import { SKALDIC_LAYA, menuLMStudio, menuModels, queuesOrders, showDownload, thinksInBrowser, type SamplingSource } from './inference';
import { HOSTED, defaultSystemOne } from './hosted';
import { fightExprTags, isRival } from './fight';
import { weatherSense } from './weather';
import {
	inTalkRange,
	talkOthers,
	talkNames,
	onSpoke,
	noteAct,
} from './player-talk';

export type { CharacterCtx, SceneHooks };

const ARC_RETRY_CAP = 1;
const HUNGRY = 'hungry';
const FULL = 'full';

/**
 * The menu's models ({@link menuModels}), again on each change, as its roles move between LM Studio and the browser. In
 * the browser, the one model on the GPU answers as many thoughts at once as parallel thinkers allows, and adding it starts
 * its download. Minds are offered queued orders when the model is big enough.
 */
export function addModels<TCtx>(director:ArcDirector<TCtx>, p:Prefs = prefs(), sampling:SamplingSource = 'menu'):ArcDirector<TCtx> {
	const models = menuModels(p, sampling);
	return director.if(thinksInBrowser(p),
		d => {
			// A loading bar over the game while it downloads (with Cancel), as well as the picker's.
			showDownload(p.browserModel, BrowserProvider.shared.download(p.browserModel));
			d.addWllama({ models });
		},
		d => d
			.addProvider(menuLMStudio(p, sampling))
			// Skaldic Laya scores in the browser beside LM Studio.
			.if(models.local.id === SKALDIC_LAYA.model, (l) => l.addWllama({ models: { local: models.local } }))
	).withMind({ offerAppendedCommands: queuesOrders(models.main.id) });
}

/**
 * How the game's minds think, whatever world they are in: the menu's models (LM Studio's or the browser's), its arc
 * format, and repairs. Play and the arc bench share it; a bench samples as each model's makers say.
 */
export function addReasoning<TCtx>(director:ArcDirector<TCtx>, p:Prefs = prefs(), sampling:SamplingSource = 'menu'):ArcDirector<TCtx> {
	return addModels(director, p, sampling)
		.withMind({ arcFormat: p.arcFormat, repairRetries: ARC_RETRY_CAP, repairPerStep: true, repairUnknownFields: true });
}

/**
 * xAI's server for `addHttp`, through the dev server's `/xai` proxy, which adds the key (`HOSTED.xai`). Its models
 * reason before every answer, at length, so they get room for it.
 */
export const XAI = { name: 'xai', baseURL: '/xai', timeoutMs: 600_000, maxTokens: 16384, enableReasoning: true };

/** As {@link addReasoning}, with xAI's `id` as every model, as the benches set it beside the local ones. */
export function addXAIReasoning<TCtx>(director:ArcDirector<TCtx>, id:string, p:Prefs = prefs()):ArcDirector<TCtx> {
	const main:ModelSpec = { id, reasoning: true, maxParallel: p.maxParallel || undefined, batchWait: p.batchThoughts ? 5 : 0 };
	return director
		.addHttp({ ...XAI, models: { main, quick: { ...main, reasoning: false }, local: { ...main, reasoning: false } } })
		.withMind({ arcFormat: p.arcFormat, repairRetries: ARC_RETRY_CAP, repairPerStep: true, repairUnknownFields: true });
}

/** Each room as regions: its `memory` for everyone in it, and each of its `memories` for that one character. */
function roomRegions(rooms:RoomDef[]):{ [region:string]:RegionSpec<CharacterCtx> } {
	return Object.fromEntries(rooms.flatMap((room):[string, RegionSpec<CharacterCtx>][] => {
		const theirs = Object.entries(room.memories ?? {}).map(([id, memory]):[string, RegionSpec<CharacterCtx>] => [`${room.name}:${id}`, { on: room.name, who: ({ character }) => idOf(character) === id, memory }]);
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
	public arc:ArcDirector<CharacterCtx, GameObject> | null = null;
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
		world.reportStep = (character, verb, args) => this.arc?.reportStep(idOf(character), { verb, args: { ...args } });
		world.enact = async (arc) => {
			const result = await this.enactPlayer(arc);
			return { ...result, reason: result.reason && showNamingText(result.reason) };
		};
		this.chat = chat;
		this.speech = new SpeechQueue(world);
		this.thoughts = new ThoughtShow(world, () => this.hooks.goals?.(this), (id) => this.arc?.collective(id)?.characters, (id) => !!this.arc?.gamemaster(id));
		this.log = log;
		this.scene = scene;
		this.hooks = scene.hooks ?? {};
		// A new game starts with no chat and no AI log on show.
		this.chat.length = 0;
		this.log.length = 0;
		this.logRun = aiLogRun(scene.id);
	}

	public configure(director:ArcDirector<CharacterCtx, GameObject>):ArcDirector<CharacterCtx, GameObject> {
		// Both System Ones, named as the menu names them; the menu picks the default, a scene may assign either. Jev
		// only with its key on the dev server (`HOSTED`).
		addReasoning(director).if(HOSTED.jev, (d) => d.addJev());
		director.models.withDefaultSystemOne(defaultSystemOne(prefs().systemOne));
		director
			.addRegions(roomRegions(this.scene.rooms ?? []))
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
			.withSight({ look: (ctx, only) => lookWorld(ctx.character, this.scene.ambient, this, only), unitName: 'm', notice: NOTICE })
			.withInventory((ctx) => inventoryOf(ctx.character))
			.withSenses((s) => s.add('followed', followedCarry).add('weather', weatherSense(this.world)))
			.withContext(this.context)
			.withKernels(this.kernels)
			.withStringifiers(EXPR_STRINGIFIERS)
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
				rehear: SPEECH_LIFE,
				// The no-parrot refusal is written for a model, so neither the player nor a routine, which no model writes, is
				// ever shown it: both may repeat.
				repeats: (speakerID) => speakerID === this.world.player?.id || !!this.arc?.character(speakerID)?.isOnRoutine,
			})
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
	public bind(director:ArcDirector<CharacterCtx, GameObject>):void {
		this.arc = director.addCharacter('Player', { tags: this.scene.player?.tags ?? [], kit: playerKit(director) });
	}

	/** The player's character in the director: the body played now. */
	public get playerCharacter():Character<CharacterCtx> | undefined {
		const body = this.world.player;
		return body && this.arc?.character(idOf(body));
	}

	public context = (id:string):CharacterCtx | undefined => {
		const character = this.world.findByID(id) ?? findObject(this.world, id);
		const npc = character?.getComponent(NPCInput);
		if (!isLiving(character) || !npc) {
			return this.arc?.gamemaster(id) ? this.bodiless(id) : undefined;
		}
		return { world: this.world, character: character, npc };
	};

	/** Each gamemaster's stand-in, by id: no body, mesh or collider, never in the world; its kernels see all of it, its sight what is around its vantage. */
	private readonly _bodiless = new Map<string, GameObject>();

	/** A gamemaster's context: its stand-in, so its watches, holes and quests have a view of the world. */
	private bodiless(id:string):CharacterCtx {
		let character = this._bodiless.get(id);
		if (!character) {
			character = new GameObject(id);
			character.addComponent(NPCInput);
			this._bodiless.set(id, character);
		}
		// It looks from its vantage (the Player in the workshop): its stand-in stands there, facing as it faces.
		const vantage = this.arc?.gamemaster(id)?.vantage;
		const at = vantage === undefined ? undefined : findObject(this.world, vantage);
		if (at) {
			const { x, y, z } = at.transform.position;
			Object.assign(character.transform.position, { x, y, z });
			character.transform.yaw = lookYaw(at);
		}
		return { world: this.world, character, npc: character.getComponent(NPCInput)! };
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

	public kernels:KernelSource<CharacterCtx> = (ctx, point) => kernelsOf(
		this.world,
		ctx.character,
		point && { x: point[0], z: point[1] },
		(go) => fightExprTags(this, ctx.character, go),
	);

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

	/** Give the character that speaks for `mind` its role as an alias, and its AI. A mind with no character left is removed. */
	public wireVoice(mind:Mind<CharacterCtx>):void {
		// A gamemaster speaks with no body.
		if (this.arc?.gamemaster(mind.id)) {
			return;
		}
		const id = mind.thinkThread();
		const character = this.world.findByID(id) ?? findObject(this.world, id);
		if (!character) {
			const collective = this.arc?.collective(mind.id);
			if (collective && collective.characters.length > 0) {
				return;
			}
			console.warn(`GameHost: no ${id}`);
			pushLog(this, 'GameHost', `no ${id} in the world`);
			if (collective) {
				this.arc?.removeCollective(mind.id);
			}
			else {
				this.arc?.removeCharacter(mind.id);
			}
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
	public characterOf(id:string):Character<CharacterCtx> | undefined {
		const go = findObject(this.world, id);
		return this.arc?.character(id) ?? (go ? this.arc?.character(go.id) ?? this.arc?.character(idOf(go)) : undefined);
	}

	/** Whether `aID` and `bID` fight on rival sides. */
	private rivals(aID:string, bID:string):boolean {
		const [a, b] = [aID, bID].map((id) => findObject(this.world, id));
		return !!a && !!b && isRival(this, a, b);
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

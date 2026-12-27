/**
 * Menu / testing settings. One JSON blob. World saves and per-scene pose stay elsewhere.
 *
 * Do not import from other files. This module is pulled in widely and must stay
 * dependency-free so it cannot form import cycles.
 */

/** A model setting left to LM Studio: its saved settings, or whatever is loaded already. */
export const AUTO = 0;
/** Most thoughts at once each runs: LM Studio's Max Concurrent Predictions, and llama.cpp's `LLAMA_MAX_SEQ` on its server and in the browser; a server the player added, as llama.cpp. */
export const MAX_PARALLEL_THINKERS:{ readonly [kind in InferenceKind]?:number } = { lmstudio: 1023, llama: 256, browser: 256 };

const BATCH_SIZES = [64, 128, 256, 512, 1024, 2048, 4096, 8192];

export type LoadPref = 'contextLength' | 'maxParallel' | 'numExperts' | 'evalBatchSize' | 'physicalBatchSize' | 'contextCheckpoints';
/** How a model is loaded: the steps of each setting past {@link AUTO}. Changing one reloads it. */
export const LOAD_STEPS:{ readonly [loadPref in LoadPref]:readonly number[] } = {
	contextLength: [2048, 4096, 8192, 16384, 32768, 65536, 131072],
	maxParallel: [1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 16, 24, 32, 48, 64, 128, 256, 512, 1023],
	numExperts: [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 24, 32, 64],
	evalBatchSize: BATCH_SIZES,
	physicalBatchSize: BATCH_SIZES,
	contextCheckpoints: [1, 2, 4, 8, 16, 32, 64, 128],
};
export const LOAD_PREFS = Object.keys(LOAD_STEPS) as LoadPref[];

/** How many tokens NPCs may reason before they answer: not at all, up to a budget, or as long as they like (-1). */
export const REASONING_BUDGETS = [0, 256, 512, 1024, 2048, -1] as const;

/** How hard NPCs reason (the library's `ReasoningEffort`), or Auto. */
export const REASONING_PREFS = ['', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const;
export type ReasoningPref = (typeof REASONING_PREFS)[number];

/** Who the player is: a character NPCs notice, one they never notice, or only a camera (no body to see or bump into). */
export const PLAYER_MODES = ['participant', 'observer', 'camera'] as const;
export type PlayerMode = (typeof PLAYER_MODES)[number];

/** A server the player added, by the id prefs and the menus know it by. */
export type CustomServerID = `custom:${string}`;

/** Where NPC minds think: LM Studio (on this machine or another), a llama.cpp server, a model wllama runs in the page, or a server the player added. */
export const INFERENCE_KINDS = ['lmstudio', 'llama', 'browser'] as const;
export type InferenceKind = (typeof INFERENCE_KINDS)[number] | CustomServerID;

/** How a server the player added is spoken to: OpenAI's API (llama-server, vLLM and most others), LM Studio's, or Ollama's. */
export const SERVER_PROTOCOLS = ['openai', 'lmstudio', 'ollama'] as const;
export type ServerProtocol = (typeof SERVER_PROTOCOLS)[number];

/** A server the player added: what it is called, how it is spoken to, and where it answers (`http://host:port`). */
export interface CustomServer {
	id:CustomServerID;
	name:string;
	protocol:ServerProtocol;
	url:string;
}

/** Whether `v` names a server the player added. */
export function isCustomServerID(v:unknown):v is CustomServerID {
	return typeof v === 'string' && v.startsWith('custom:');
}

/** The System One behind `choose`: none, TypeSafe's Jev, or the local chat model scoring the choices. */
export const SYSTEM_ONE_KINDS = ['off', 'jev', 'local'] as const;
export type SystemOneKind = (typeof SYSTEM_ONE_KINDS)[number];

/** How characters sound as they speak: not at all, a babble in their pitch, or their own voice from the speech model (silent where none is made; babble with no speech model). */
export const VOICE_KINDS = ['off', 'babble', 'spoken'] as const;
export type VoiceKind = (typeof VOICE_KINDS)[number];

/**
 * Where the player's speech is written down, or characters' lines said aloud: on the Llama app's server while it
 * answers with the model, else in the browser (`auto`); in the browser; on the Llama app's server; on a server the
 * player added; or nowhere.
 */
export const SPEECH_SOURCES = ['auto', 'browser', 'llama', 'off'] as const;
export type SpeechSource = (typeof SPEECH_SOURCES)[number] | CustomServerID;

/**
 * Shadows: picked for this machine's speed (never Off), none, still-scene maps with soft capsule shadows standing in
 * for characters, or realtime at 256 or 512 per side.
 */
export const SHADOW_QUALITIES = ['auto', 'off', 'simple', 'low', 'high'] as const;
export type ShadowQuality = (typeof SHADOW_QUALITIES)[number];
/** A quality the renderer runs: anything but `auto`. */
export type ShadowTier = Exclude<ShadowQuality, 'auto'>;

/** How NPC minds write an Arc (the library's `ArcFormat`): Arc text, Arc JSON, or JSON the server must follow. */
export const ARC_FORMATS = ['text', 'json', 'schema'] as const;
export type ArcFormatPref = (typeof ARC_FORMATS)[number];

/** A volume slider's curve: silence at the bottom, `middle` halfway, `max` at the top. */
export interface VolumeSlider {
	max:number;
	middle:number;
}

export const MUSIC_SLIDER:VolumeSlider = { max: 0.25, middle: 0.1 };
export const SFX_SLIDER:VolumeSlider = { max: 2, middle: 1.4 };

function steepness(slider:VolumeSlider):number {
	return Math.log(slider.middle / slider.max) / Math.log(0.5);
}

/** The volume `slider` sets at `at` (0–1). */
export function sliderVolume(slider:VolumeSlider, at:number):number {
	return slider.max * at ** steepness(slider);
}

/** Where `slider` sits (0–1) for `volume`. */
export function sliderAt(slider:VolumeSlider, volume:number):number {
	return Math.min(1, (volume / slider.max) ** (1 / steepness(slider)));
}

/** Music turned on at zero volume comes back at this; also where it starts. */
const MUSIC_ON_VOLUME = MUSIC_SLIDER.middle;

const DEFAULT = {
	player: 'observer' as PlayerMode,
	ai: true,
	detailMaps: true,
	shadows: 'auto' as ShadowQuality,
	/** Frames per second and the graphics memory in use, in the top-right corner. */
	cornerStats: false,
	/** Dots over the head of a mind thinking. Apart from the minds at work below, which it outlasts. */
	thinkingBubbles: true,
	/** The card beside a character the player points at (`Scene.inspect`). Apart from the minds at work below. */
	characterTooltips: true,
	/** Everything below at once; each keeps its own setting while this is off. */
	mindVisuals: true,
	/** A slate by a thinking mind's head, writing its Arc as the model does. */
	arcSlates: true,
	/** Each order a commander issues flies to its units along an arc. */
	orderArcs: true,
	/** An icon over the head of whoever is calling a tool. */
	toolIcons: true,
	/** Calling a tool shows in the body: reading a map, a hand to the ear. Never over a move it is making. */
	toolPoses: true,
	/** Light round whoever is calling a tool. */
	toolFx: true,
	/** The trials a gamemaster's work is tried in first (a fight in an arena) are heard while they run. */
	simulationSounds: true,
	/** The trial playing now, from above in a corner: the knights, what each does, and every sound heard. */
	simulationView: true,
	/** Music volume, as `MUSIC_SLIDER` sets it. */
	music: MUSIC_ON_VOLUME,
	/** Sound effects volume, as `SFX_SLIDER` sets it. */
	sfx: SFX_SLIDER.middle,
	/** The language characters speak and the player is heard in: English, Multilingual, or a language's English name. */
	language: 'English',
	/** How characters sound as they speak (`VOICE_KINDS`). */
	voices: 'spoken' as VoiceKind,
	muted: false,
	/** Music off in the scene picker and in scenes alike; its volume is kept. */
	musicMuted: false,
	musicPlayerOpen: false,
	inference: 'lmstudio' as InferenceKind,
	/** The model id on the server NPCs think on (LM Studio or llama.cpp). Empty: the server's pick. */
	model: '',
	/** The browser model's file when `inference` is `browser`. */
	browserModel: '',
	playerKind: '',
	maxParallel: AUTO as number,
	contextLength: AUTO as number,
	/** Experts of a mixture of experts that run. */
	numExperts: AUTO as number,
	/** Prompt tokens taken in at a time, and computed at a time on the GPU. */
	evalBatchSize: AUTO as number,
	physicalBatchSize: AUTO as number,
	/** Points in a prompt LM Studio keeps the state of, to go back to. */
	contextCheckpoints: AUTO as number,
	batchThoughts: true,
	reasoningBudget: 512 as number,
	/** How hard NPCs reason, of their model's levels. Empty: low, where it has that. */
	reasoningEffort: '' as ReasoningPref,
	/** How freely NPCs pick each word: 0 always the likeliest, 2 wild. */
	temperature: 1 as number,
	arcFormat: 'schema' as ArcFormatPref,
	systemOne: 'local' as SystemOneKind,
	/** The local System One's model id: a chat model scored, or a decision model. Empty: the main model. */
	decisionModel: '',
	/** Where the player's speech is written down (`SPEECH_SOURCES`). */
	hears: 'auto' as SpeechSource,
	/** Where characters' lines are said aloud (`SPEECH_SOURCES`). */
	speaks: 'auto' as SpeechSource,
	/** The model that writes down speech on the server `hears` names. Empty: the game's own pick. */
	hearsModel: '',
	/** The model that says lines aloud on the server `speaks` names. Empty: the game's own pick. */
	speaksModel: '',
	/** The models above were picked and started with once, so the init screen offers them as they are. */
	hasChosenModels: false,
	/** The servers the player added. */
	customServers: [] as readonly CustomServer[],
	aiLogSource: '',
	/** The AI log shows every prompt and reply, not only what the slates show. */
	aiLogFull: false,
};

export type Prefs = typeof DEFAULT;

type PrefsWatch = (next:Readonly<Prefs>, prev:Readonly<Prefs>)=>void;

/** How each field is read from untrusted input. `fallback` is the value kept when `v` is unusable. */
const FIELDS:{ [K in keyof Prefs]:(v:unknown, fallback:Prefs[K])=>Prefs[K] } = {
	player: (v, fallback) => PLAYER_MODES.find((mode) => mode === v) ?? fallback,
	ai: bool,
	detailMaps: bool,
	shadows: (v, fallback) => SHADOW_QUALITIES.find((q) => q === v) ?? fallback,
	cornerStats: bool,
	thinkingBubbles: bool,
	characterTooltips: bool,
	mindVisuals: bool,
	arcSlates: bool,
	orderArcs: bool,
	toolIcons: bool,
	toolPoses: bool,
	toolFx: bool,
	simulationSounds: bool,
	simulationView: bool,
	music: volume(MUSIC_SLIDER),
	sfx: volume(SFX_SLIDER),
	language: (v, fallback) => (typeof v === 'string' && v.trim() ? v.trim() : fallback),
	voices: (v, fallback) => VOICE_KINDS.find((kind) => kind === v) ?? fallback,
	muted: bool,
	musicMuted: bool,
	musicPlayerOpen: bool,
	inference: (v, fallback) => INFERENCE_KINDS.find((kind) => kind === v) ?? (isCustomServerID(v) ? v : fallback),
	model: str,
	// A GGUF's URL; the game runs nothing else in the browser.
	browserModel: (v, fallback) => (typeof v === 'string' && /\.gguf$/.test(v) ? v : fallback),
	playerKind: str,
	maxParallel: loadStep('maxParallel'),
	contextLength: loadStep('contextLength'),
	numExperts: loadStep('numExperts'),
	evalBatchSize: loadStep('evalBatchSize'),
	physicalBatchSize: loadStep('physicalBatchSize'),
	contextCheckpoints: loadStep('contextCheckpoints'),
	batchThoughts: bool,
	reasoningBudget: (v, fallback) => REASONING_BUDGETS.find((budget) => budget === v) ?? fallback,
	reasoningEffort: (v, fallback) => REASONING_PREFS.find((effort) => effort === v) ?? fallback,
	temperature: (v, fallback) => (Number.isFinite(Number(v)) ? Math.min(2, Math.max(0, Math.round(Number(v) * 20) / 20)) : fallback),
	arcFormat: (v, fallback) => ARC_FORMATS.find((format) => format === v) ?? fallback,
	systemOne: (v, fallback) => SYSTEM_ONE_KINDS.find((kind) => kind === v) ?? fallback,
	decisionModel: str,
	hears: (v, fallback) => SPEECH_SOURCES.find((source) => source === v) ?? (isCustomServerID(v) ? v : fallback),
	speaks: (v, fallback) => SPEECH_SOURCES.find((source) => source === v) ?? (isCustomServerID(v) ? v : fallback),
	hearsModel: str,
	speaksModel: str,
	hasChosenModels: bool,
	customServers: (v, fallback) => (Array.isArray(v) ? v.filter(isCustomServer) : fallback),
	aiLogSource: str,
	aiLogFull: bool,
};

let live:Readonly<Prefs> | null = null;
/** This page does not write prefs to storage, so test pages can differ. Cleared by a reload. */
let detached = false;
const watches = new Set<PrefsWatch>();

/** Known keys of `raw`, each sanitized. An unusable value keeps `base`'s. Unknown keys are dropped. */
export function coercePrefsPatch(raw:unknown, base:Prefs = prefs()):Partial<Prefs> {
	const out:{ [key:string]:unknown } = {};
	if (typeof raw !== 'object' || raw === null) {
		return out;
	}
	for (const [key, value] of Object.entries(raw)) {
		if (key in FIELDS) {
			out[key] = coerceField(key as keyof Prefs, value, base);
		}
	}
	return out as Partial<Prefs>;
}

function coerceField<K extends keyof Prefs>(key:K, value:unknown, base:Prefs):Prefs[K] {
	return FIELDS[key](value, base[key]);
}

function loadStored():Prefs {
	const raw = lsGet(KEY);
	if (!raw) {
		return { ...DEFAULT };
	}
	try {
		return { ...DEFAULT, ...coercePrefsPatch(JSON.parse(raw), DEFAULT) };
	}
	catch {
		return { ...DEFAULT };
	}
}

/** The prefs now. Never changed in place: `setPrefs` puts a new object in its stead. */
export function prefs():Readonly<Prefs> {
	return live ??= loadStored();
}

export function prefsDetached():boolean {
	return detached;
}

/** Drop the in-memory copy and the detached mode, as a page reload would. */
export function reloadPrefs():void {
	live = null;
	detached = false;
}

export function watchPrefs(fn:PrefsWatch):()=>void {
	watches.add(fn);
	return () => {
		watches.delete(fn);
	};
}

/** `persist: false` detaches this page: from then on no pref change here reaches storage. */
export function setPrefs(patch:Partial<Prefs>, persist = true):Readonly<Prefs> {
	const prev = prefs();
	if (!persist) {
		detached = true;
	}
	const next = { ...prev, ...coercePrefsPatch(patch, prev) };
	live = next;
	if (!detached) {
		lsSet(KEY, JSON.stringify(next));
	}
	for (const fn of watches) {
		fn(next, prev);
	}
	return next;
}

/** URL query wins when present; otherwise the stored player mode (default observer) and ai (default on). */
export function flagsFromURL(url:{ player?:PlayerMode; ai?:boolean }):Pick<Prefs, 'player' | 'ai'> {
	const p = prefs();
	return {
		player: url.player ?? p.player,
		ai: url.ai ?? p.ai,
	};
}

/**
 * Music at zero volume is music off. Turning it up turns it on; turning it to zero turns it off and keeps `restore`
 * (the volume before the slider went down) for turning it back on.
 */
export function setMusicVolume(music:number, restore:number):Readonly<Prefs> {
	return setPrefs(music > 0 ? { music, musicMuted: false } : { music: restore, musicMuted: true });
}

/** Music on or off, with `patch`. Turned on at zero volume, it comes back at `MUSIC_ON_VOLUME`. */
export function setMusicMuted(musicMuted:boolean, patch:Partial<Prefs> = {}):Readonly<Prefs> {
	const silent = !musicMuted && prefs().music === 0;
	return setPrefs({ ...patch, musicMuted, ...(silent ? { music: MUSIC_ON_VOLUME } : {}) });
}

/** A load setting as the menu shows it: a context in thousands, the rest as they are. */
export function loadLabel(key:LoadPref, n:number):string {
	return n === AUTO ? 'Auto' : key === 'contextLength' && n >= 1024 ? `${Math.round(n / 1024)}k` : String(n);
}

export function lsGet(key:string):string | null {
	try {
		return localStorage.getItem(key);
	}
	catch {
		return null;
	}
}

export function lsSet(key:string, value:string):boolean {
	try {
		localStorage.setItem(key, value);
		return true;
	}
	catch {
		return false;
	}
}

export function lsDel(key:string):void {
	try {
		localStorage.removeItem(key);
	}
	catch {
		// private mode
	}
}

export function reasoningLabel(budget:number):string {
	return budget === 0 ? 'Off' : budget < 0 ? 'No limit' : budget >= 1024 ? `${budget / 1024}k` : String(budget);
}

/** The reasoning budget `delta` steps along from `current`: Off, then longer, then no limit. */
export function nudgeReasoningBudget(current:number, delta:number):number {
	const i = Math.max(0, REASONING_BUDGETS.findIndex((budget) => budget === current));
	return REASONING_BUDGETS[Math.max(0, Math.min(REASONING_BUDGETS.length - 1, i + delta))];
}

/** The next of `key`'s steps up or down from `current`, up to `max`; itself past the first or the last. */
export function nudgeLoad(key:LoadPref, current:number, up:boolean, max = Infinity):number {
	const steps = LOAD_STEPS[key].filter((step) => step <= max);
	return (up ? steps.find((step) => step > current) : steps.filter((step) => step < current).at(-1)) ?? current;
}

const KEY = 'arc-director.prefs.v1';

/** Reads load setting `key`: {@link AUTO}, or anything up to its last step. */
function loadStep(key:LoadPref):(v:unknown, fallback:number)=>number {
	return (v, fallback) => clampInt(v, AUTO, Math.max(...LOAD_STEPS[key]), fallback);
}

function clampInt(n:unknown, min:number, max:number, fallback:number):number {
	const v = typeof n === 'number' ? n : Number(n);
	if (!Number.isFinite(v)) {
		return fallback;
	}
	return Math.min(max, Math.max(min, Math.round(v)));
}

/** A volume from 0 to as loud as `slider` goes. */
function volume(slider:VolumeSlider):(n:unknown, fallback:number)=>number {
	return (n, fallback) => {
		const v = typeof n === 'number' ? n : Number(n);
		if (!Number.isFinite(v)) {
			return fallback;
		}
		return Math.max(0, Math.min(slider.max, v));
	};
}

function isCustomServer(v:unknown):v is CustomServer {
	if (typeof v !== 'object' || v === null) {
		return false;
	}
	const s = v as Partial<CustomServer>;
	return isCustomServerID(s.id) && typeof s.name === 'string' && typeof s.url === 'string' && SERVER_PROTOCOLS.some((p) => p === s.protocol);
}

function bool(v:unknown, fallback:boolean):boolean {
	return typeof v === 'boolean' ? v : fallback;
}

function str(v:unknown, fallback:string):string {
	return typeof v === 'string' ? v.trim() : fallback;
}

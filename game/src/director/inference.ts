import { reactive } from 'vue';
import wllamaWasm from '@wllama/wllama/esm/wasm/wllama.wasm?url';
import {
	BrowserProvider,
	Skaldic,
	SKALDIC_BROWSER_MODELS,
	LMStudio,
	asModelList,
	fetchModelCatalog,
	fittingModel,
	gpuMemory,
	isDecisionModel,
	isEmbeddingModel,
	isEncoderModel,
	isLoadedModel,
	ModelDownload,
	recommendedSampling,
	type ModelInfo,
	type HttpConfig,
	type ModelSpec,
	type Sampling,
} from 'arc-director';
import { sumBy, upperFirst } from 'arc-director/utils';
import { LLAMA_ROOT, LM_STUDIO_ROOT } from './server-roots';
import { AUTO, LOAD_PREFS, prefs, setPrefs, watchPrefs, isCustomServerID, type CustomServer, type CustomServerID, type InferenceKind, type ServerProtocol, type LoadPref, type Prefs, type SpeechSource, type SystemOneKind } from '../prefs';
import type { HudModelOption } from '../ui/hud-model';

/**
 * A model the game offers to run in the browser: its id as `addWllama` takes it, what it costs to download,
 * and roughly how much GPU memory it holds once loaded (weights, cache and working space).
 */
export type BrowserModel = {
	model:string;
	label:string;
	downloadGB:number;
	memoryGB:number;
};

export const BROWSER_MODELS:BrowserModel[] = [
	{ model: SKALDIC_BROWSER_MODELS[Skaldic.Gemma4E4B], label: 'Skaldic Gemma 4 E4B', downloadGB: 4.6, memoryGB: 6 },
	// A community split of unsloth's Q4_K_M, pinned to the commit checked.
	{ model: 'https://huggingface.co/888rok/gemma-4-12b-it-Q4_K_M-wllama-split/resolve/f53c74af7a1f7bde67e17d1fbede0c8eece29b35/gemma-4-12b-it-Q4_K_M-00001-of-00004.gguf', label: 'Gemma 4 12B', downloadGB: 7.1, memoryGB: 9 },
];

/**
 * Skaldic Laya: a decision model trained on the game's quick decisions, offered beside the main model as the System One.
 * LM Studio's is found by its id; the browser's is the library's own (`Skaldic.Laya`), on its own engine.
 */
export const SKALDIC_LAYA = { match: /skaldic-laya/i, label: 'Skaldic Laya', sizeGB: 0.45, memoryGB: 0.6, model: SKALDIC_BROWSER_MODELS[Skaldic.Laya] };

const KOKORO = 'https://huggingface.co/ggml-org/Kokoro-82M-GGUF/resolve/ed4a98eab16351c7d803ff011e88267a5b036666/';
const QWEN3_ASR = 'https://huggingface.co/ggml-org/Qwen3-ASR-0.6B-GGUF/resolve/b98bf4381df3b400b929dcaff0dc83b6dafe221b/';

/** What a model does for the minds, one tab of the model picker each: thinks, makes quick decisions, hears the player, speaks. */
export const MODEL_JOBS = ['thinks', 'decides', 'hears', 'speaks'] as const;
export type ModelJob = (typeof MODEL_JOBS)[number];
export type SpeechJob = Extract<ModelJob, 'hears' | 'speaks'>;

/** A browser model that hears or speaks: its projector file loads beside it, on an engine of its own. */
export interface BrowserSpeechModel extends BrowserModel {
	mmproj:string;
}

/** What a speech job runs on: its role on the director and the flag it is added with, the browser's model, the Llama app's. */
export interface SpeechJobRow {
	role:string;
	flag:'transcription' | 'speech';
	browser:BrowserSpeechModel;
	/** The Llama app's model when the menu names none: its server runs in router mode, its models folder holding each model's GGUF and its `mmproj` in a folder named as the id. */
	serverModel:string;
	/** The pref naming the Llama app's model. */
	modelPref:'hearsModel' | 'speaksModel';
}

/**
 * The speech jobs, one row each, the browser's models pinned to the commit checked: `ears` writes down what the player
 * says into the microphone, `mouth` says the characters' lines aloud.
 */
export const SPEECH_JOBS:{ readonly [job in SpeechJob]:SpeechJobRow } = {
	hears: {
		role: 'ears',
		flag: 'transcription',
		browser: { model: `${QWEN3_ASR}Qwen3-ASR-0.6B-Q8_0.gguf`, mmproj: `${QWEN3_ASR}mmproj-Qwen3-ASR-0.6B-Q8_0.gguf`, label: 'Qwen3-ASR 0.6B', downloadGB: 1.02, memoryGB: 1.3 },
		serverModel: 'ggml-org/Qwen3-ASR-0.6B-GGUF:Q8_0',
		modelPref: 'hearsModel',
	},
	speaks: {
		role: 'mouth',
		flag: 'speech',
		browser: { model: `${KOKORO}Kokoro-82M-F32.gguf`, mmproj: `${KOKORO}mmproj-Kokoro-82M-F16.gguf`, label: 'Kokoro 82M', downloadGB: 0.27, memoryGB: 0.5 },
		serverModel: 'ggml-org/Kokoro-82M-GGUF:F32',
		modelPref: 'speaksModel',
	},
};
const SPEECH_ROWS = Object.entries(SPEECH_JOBS) as [SpeechJob, SpeechJobRow][];

/** A model the Llama app downloads by its name, what it costs to download, and its name in the menus. */
export interface LlamaModel {
	model:string;
	label:string;
	downloadGB:number;
}

/** The model the Llama app downloads for NPCs to think with. */
export const LLAMA_THINKING:LlamaModel = { model: 'ggml-org/gemma-4-E4B-it-GGUF:Q4_0', label: 'Gemma 4 E4B', downloadGB: 5.2 };

/** Every model the picker offers to download into the Llama app: the one to think with, and the speech models, the same files the browser runs. */
const LLAMA_MODELS:LlamaModel[] = [LLAMA_THINKING, ...SPEECH_ROWS.map(([, row]) => ({ model: row.serverModel, label: row.browser.label, downloadGB: row.browser.downloadGB }))];

/** The model the picker offers to download into the Llama app by `id`, if it is one. */
export function llamaModelOf(id:string):LlamaModel | undefined {
	return LLAMA_MODELS.find((m) => m.model === id);
}

/** Every file the browser keeps of the speech models, so clearing out models the game no longer offers keeps them. */
const SPEECH_FILES = SPEECH_ROWS.flatMap(([, { browser }]) => [browser.model, browser.mmproj]);

/** Gigabytes of GPU memory Skaldic Laya and the speech models take beside the main model, so the main model is recommended with room for them. */
const BESIDE_GB = SKALDIC_LAYA.memoryGB + sumBy(SPEECH_ROWS, ([, { browser }]) => browser.memoryGB);

// The engine runs from the game's own copy of wllama, not a CDN.
BrowserProvider.shared = new BrowserProvider({ wasm: wllamaWasm });

/**
 * The decision model the menu picked, or `''` for the main model scoring its own choices: Skaldic Laya's download,
 * which runs in the browser beside either, or with LM Studio also one of its models by id.
 */
export function decisionModelOf(p:Pick<Prefs, 'inference' | 'systemOne' | 'decisionModel'>):string {
	if (p.systemOne !== 'local') {
		return '';
	}
	// The browser has no LM Studio models.
	return p.inference === 'browser' && p.decisionModel !== SKALDIC_LAYA.model ? '' : p.decisionModel;
}

/**
 * How a model picks its tokens: its makers' settings with the menu's temperature, as in play, or with the settings given
 * over them (none for the makers' own), as a bench runs every model so their scores compare.
 */
export type SamplingSource = 'menu' | Sampling;

/** Whether NPCs think in the browser: it is picked, and so is a model there. */
export function thinksInBrowser(p:Pick<Prefs, 'inference' | 'browserModel'>):boolean {
	return p.inference === 'browser' && !!p.browserModel;
}

/** How a browser model is loaded on Auto. */
export const BROWSER_AUTO:{ readonly [loadPref in LoadPref]?:number } = { contextLength: 32768, maxParallel: 4 };

/**
 * How the menu runs its chat model, wherever it runs: context, reasoning (off at a budget of 0, unbounded below it) and
 * how hard, temperature, thoughts at once, and whether new thoughts wait (5 s at most) to start together. What loads it, on
 * Auto, is as LM Studio has it loaded or saved; the browser has no settings of its own to go by.
 */
export function menuModel(p:Prefs, sampling:SamplingSource = 'menu'):Pick<ModelSpec, 'contextLength' | 'reasoning' | 'reasoningBudget' | 'reasoningEffort' | 'sampling' | 'maxParallel' | 'load' | 'batchWait'> {
	const auto = thinksInBrowser(p) ? BROWSER_AUTO : {};
	const { contextLength, maxParallel, ...load } = { ...auto, ...Object.fromEntries(LOAD_PREFS.filter((key) => p[key] !== AUTO).map((key) => [key, p[key]])) } as { [loadPref in LoadPref]?:Prefs[loadPref] };
	return {
		contextLength,
		maxParallel,
		load,
		reasoningEffort: p.reasoningEffort || undefined,
		reasoning: p.reasoningBudget !== 0,
		reasoningBudget: p.reasoningBudget > 0 ? p.reasoningBudget : undefined,
		sampling: sampling === 'menu' ? { temperature: p.temperature } : sampling,
		batchWait: p.batchThoughts ? 5 : 0,
	};
}

/**
 * The menu's chat model three ways, one loaded model under them all: `main`, which every mind thinks with unless a
 * scene assigns another; `quick`, without reasoning, for minds that must answer mid-fight; and `local`, the System
 * One that scores `choose` picks with it, or the menu's decision model (Skaldic Laya on its own engine, as it is).
 */
export function menuModels(p:Prefs, sampling:SamplingSource = 'menu'):{ main:ModelSpec; quick:ModelSpec; local:ModelSpec } {
	const main:ModelSpec = { id: (thinksInBrowser(p) ? p.browserModel : p.model) || undefined, ...menuModel(p, sampling) };
	const quick = { ...main, reasoning: false };
	const decider = decisionModelOf(p);
	return { main, quick, local: decider === SKALDIC_LAYA.model ? { id: decider } : { ...quick, id: decider || main.id } };
}

function newLMStudio():LMStudio {
	return new LMStudio({ baseURL: `${LM_STUDIO_ROOT}/v1` });
}

/** The one LM Studio of every scene and the main menu, so a model the menu loads is the one a scene thinks with. */
const playLMStudio = newLMStudio();

/**
 * LM Studio running the menu's models, all but Skaldic Laya, which runs in the browser beside it: the one the game plays
 * on, or one of its own for a bench, sampling as it is told.
 */
export function menuLMStudio(p:Prefs, sampling:SamplingSource = 'menu'):LMStudio {
	return (sampling === 'menu' ? playLMStudio : newLMStudio()).configure({ models: serverRoles(p, sampling) });
}

/** The menu's models a server runs: all but Skaldic Laya, which runs in the browser beside it. */
function serverRoles(p:Prefs, sampling:SamplingSource):{ [role:string]:ModelSpec } {
	const { local, ...chat } = menuModels(p, sampling);
	return local.id === SKALDIC_LAYA.model ? chat : { ...chat, local };
}

/**
 * Each server the player added, for the provider its protocol takes: running the menu's models while NPCs think on it,
 * and the speech models the menu runs on it ({@link menuSpeech}), through OpenAI's speech and transcription routes.
 */
export function menuCustomServers(p:Prefs, sampling:SamplingSource = 'menu'):{ protocol:ServerProtocol; config:HttpConfig }[] {
	const speech = menuSpeech(p).servers;
	return p.customServers.map((s) => ({ protocol: s.protocol, config: { name: s.id, baseURL: `${s.url}/v1`, models: { ...p.inference === s.id ? serverRoles(p, sampling) : {}, ...speech[s.id] } } }));
}

/**
 * The llama.cpp server for `addLlamaCPP`: the menu's models while NPCs think on it, and the speech models the menu runs on
 * it ({@link menuSpeech}).
 */
export function menuLlama(p:Prefs, sampling:SamplingSource = 'menu'):HttpConfig {
	return { name: 'llama', baseURL: `${LLAMA_ROOT}/v1`, fetch: llamaFetch, models: { ...p.inference === 'llama' ? serverRoles(p, sampling) : {}, ...menuSpeech(p).servers.llama } };
}

/**
 * Loads the menu's LM Studio model now, as the menu says, rather than at its first thought: `main`, or the one making
 * quick decisions. True once it is loaded; why it failed is {@link ModelServer.error}.
 */
export async function loadLMStudio(role:'main' | 'local' = 'main'):Promise<boolean> {
	lmStudio.loading += 1;
	lmStudio.error = '';
	try {
		await menuLMStudio(prefs()).load(role);
	}
	catch (err:unknown) {
		lmStudio.error = errorText(err);
	}
	finally {
		lmStudio.loading -= 1;
	}
	await listLMStudioModels();
	return !lmStudio.error;
}

/**
 * Whether `model` (an LM Studio id, or a browser model's file) is Gemma 4 12B or larger: those queue orders after what
 * units do (`offerAppendedCommands`) when they mean to, and never on an urgent order. Smaller ones barely do.
 */
export function queuesOrders(model:string | undefined):boolean {
	const size = /gemma-?4\D*?(\d+)b/i.exec(model ?? '');
	return !!size && Number(size[1]) >= 12;
}

/** The model the LM Studio steps ask for: the best that runs on most GPUs. */
export const LM_STUDIO_MODEL = { id: 'google/gemma-4-e4b', label: 'Gemma 4 E4B' };

/** A server NPCs may think on. */
export type ServerKind = Exclude<InferenceKind, 'browser'>;

/** A model server as it last answered: its models, loaded ones first, embeddings left out. */
export interface ModelServer {
	kind:ServerKind;
	/** Its name, as the menus show it. */
	name:string;
	/** Its name inside a sentence (`the Llama app`). */
	inSentence:string;
	models:HudModelOption[];
	/** Asked at least once, so an empty list means it is off rather than unknown. */
	listed:boolean;
	listing:boolean;
	/** It answered when last asked, with models or none. */
	answering:boolean;
	/** Loads under way. */
	loading:number;
	/** Why the last load failed. */
	error:string;
	/** It is there, and refuses this page its answers: its CORS lets no other page in. */
	refusesPage:boolean;
}

function newServer(kind:ServerKind, name:string, inSentence:string):ModelServer {
	return { kind, name, inSentence, models: [], listed: false, listing: false, answering: false, loading: 0, error: '', refusesPage: false };
}

/** LM Studio, as its server last listed its models. */
export const lmStudio = reactive(newServer('lmstudio', 'LM Studio', 'LM Studio'));

/** The Llama app's server (llama.cpp in router mode), as it last listed its models: every model in its folder or cache. */
export const llamaServer = reactive(newServer('llama', 'Llama app', 'the Llama app'));

/**
 * Every model server, by kind: LM Studio, the Llama app, and each the player added, which stays here once removed, so
 * a pick of it still reads.
 */
export const MODEL_SERVERS:{ [kind in ServerKind]:ModelServer } = reactive({ lmstudio: lmStudio, llama: llamaServer });

/** Asks every server asked before for its models again: one started, stopped or given other models since answers as it is now. */
export function askServersAgain():void {
	for (const server of Object.values(MODEL_SERVERS)) {
		if (server.listed) {
			void askServer(server.kind);
		}
	}
}

/** Asks server `kind` for its models now. */
export function askServer(kind:ServerKind):Promise<void> {
	switch (kind) {
		case 'lmstudio': return askLMStudio();
		case 'llama': return askLlamaServer();
		default: return askCustomServer(kind);
	}
}

/** The servers the player added, as they last answered, in the order added. */
export function customServers():ModelServer[] {
	return inferenceSetup.customServers.map((s) => MODEL_SERVERS[s.id]);
}

/** Adds a server the player named, and asks it what it serves. */
export function addCustomServer(server:Omit<CustomServer, 'id'>):void {
	const id:CustomServerID = `custom:${Date.now().toString(36)}`;
	setPrefs({ customServers: [...prefs().customServers, { ...server, id }] });
	void askCustomServer(id);
}

/** Removes server `id` the player added; what ran on it is unpicked ({@link unpickServer}). */
export function removeCustomServer(id:CustomServerID):void {
	setPrefs({ customServers: prefs().customServers.filter((s) => s.id !== id), ...unpickServer(prefs(), id) });
}

/** The prefs of `p` that pick server `id`, put back: NPCs thinking on it go back to the Llama app, and speech to where it can run. */
function unpickServer(p:Prefs, id:CustomServerID):Partial<Prefs> {
	return {
		...p.inference === id ? { inference: 'llama', model: '' } : {},
		...p.hears === id ? { hears: 'auto', hearsModel: '' } : {},
		...p.speaks === id ? { speaks: 'auto', speaksModel: '' } : {},
	};
}

/** Each server in `list` in {@link MODEL_SERVERS}, named as the player named it, else by its address. */
function syncCustomServers(list:readonly CustomServer[]):void {
	for (const s of list) {
		const name = s.name || s.url.replace(/^\w+:\/\//, '');
		MODEL_SERVERS[s.id] ??= newServer(s.id, name, name);
		Object.assign(MODEL_SERVERS[s.id], { name, inSentence: name });
	}
}

/** Lists the models of server `id` the player added. */
async function askCustomServer(id:CustomServerID):Promise<void> {
	const entry = prefs().customServers.find((s) => s.id === id);
	if (entry) {
		await listingSpeech(() => listServer(MODEL_SERVERS[id], entry.url));
	}
}

/** Runs `list`, a server asked for its models, and tells {@link watchSpeech} when that changed where speech can run. */
async function listingSpeech(list:()=>Promise<void>):Promise<void> {
	const before = JSON.stringify(menuSpeech(prefs()));
	await list();
	if (JSON.stringify(menuSpeech(prefs())) !== before) {
		speechChanged();
	}
}

/** Lists the models `server` answers with at `root` (OpenAI's `/v1/models`): one that answers with none is still there, to put models in. */
async function listServer(server:ModelServer, root:string):Promise<void> {
	if (server.listing) {
		return;
	}
	server.listing = true;
	try {
		const url = `${root}/v1/models`;
		const res = await fetch(url, { signal: AbortSignal.timeout(3000) }).catch(() => undefined);
		server.answering = !!res?.ok;
		server.models = modelOptions(res?.ok ? asModelList(await res.json().catch(() => undefined)) : []);
		// Unread, a page's request reaches a server whatever its CORS says: one that answers so refused this page.
		server.refusesPage = !res && await fetch(url, { mode: 'no-cors', signal: AbortSignal.timeout(3000) }).then(() => true, () => false);
		server.listed = true;
	}
	finally {
		server.listing = false;
	}
}

/**
 * Lists LM Studio's models into {@link lmStudio}, only once LM Studio is where NPCs think: contacting it makes the
 * browser ask leave to reach apps on this device.
 */
export async function listLMStudioModels():Promise<void> {
	if (prefs().inference === 'lmstudio') {
		await askLMStudio();
	}
}

/** Lists LM Studio's models into {@link lmStudio} now: once the player picked LM Studio, since asking it makes the browser ask leave first. */
export async function askLMStudio():Promise<void> {
	if (lmStudio.listing) {
		return;
	}
	lmStudio.listing = true;
	try {
		lmStudio.models = modelOptions(await fetchModelCatalog(LM_STUDIO_ROOT));
		lmStudio.answering = lmStudio.models.length > 0;
		lmStudio.listed = true;
	}
	finally {
		lmStudio.listing = false;
	}
}

/** Lists the llama.cpp server's models into {@link llamaServer}: one that answers with none is still there, to put models in. */
export async function askLlamaServer():Promise<void> {
	if (llamaServer.listing) {
		return;
	}
	await listingSpeech(async () => {
		await listServer(llamaServer, LLAMA_ROOT);
		for (const { model } of LLAMA_MODELS) {
			const state = inferenceSetup.models[model];
			state.cached = state.loaded = llamaHas(model);
		}
	});
}

/** `fetch` for the Llama app's server: an answer that a model failed to load has its models asked again, so the picker shows it at once. */
export const llamaFetch:typeof fetch = async (input, init) => {
	const res = await fetch(input, init);
	if (res.status >= 500) {
		void res.clone().text().then((text) => {
			if (/failed to load/i.test(text)) {
				void askLlamaServer();
			}
		}, () => undefined);
	}
	return res;
};

/** Whether the Llama app's server answers and lists `row`'s model as `choice` names it. */
function isOnLlama(choice:Pick<Prefs, SpeechJobRow['modelPref']>, row:SpeechJobRow):boolean {
	return llamaServer.answering && llamaHas(choice[row.modelPref] || row.serverModel);
}

/** Whether the Llama app's server listed `id`, whose repository it may spell in another case. */
function llamaHas(id:string):boolean {
	return !!llamaListed(id);
}

/** `id` as the Llama app's server listed it, whose repository it may spell in another case. */
function llamaListed(id:string):HudModelOption | undefined {
	return llamaServer.models.find((m) => m.id.toLowerCase() === id.toLowerCase());
}

/** The model the picker offers to download into the Llama app as `id`, while the app answers without it. */
export function llamaOffer(id:string):LlamaModel | undefined {
	return llamaServer.answering && !llamaHas(id) ? llamaModelOf(id) : undefined;
}

/** A server's catalog as the menus list it: loaded ones first, embeddings left out. */
function modelOptions(catalog:ModelInfo[]):HudModelOption[] {
	// A model on this machine and on a linked one is listed once per machine, alike: one row, with its count.
	const chat = catalog.filter((m, i) => !isEmbeddingModel(m) && catalog.findIndex((other) => other.id === m.id) === i);
	return chat
		.map((m) => ({
			id: m.id,
			loaded: isLoadedModel(m),
			decision: isDecisionModel(m),
			devices: catalog.filter((other) => other.id === m.id).length,
			encoder: isEncoderModel(m),
			params: paramsOf(m),
			gb: m.sizeBytes === undefined ? undefined : m.sizeBytes / 1e9,
			reasoning: m.reasoning?.allowed,
			isMixtureOfExperts: m.isMixtureOfExperts,
			isLlamaCPP: !m.format || m.format === 'gguf',
			maxContextLength: m.maxContextLength,
			loadedConfig: m.loadedConfig,
			modalities: m.modalities,
			failed: m.state === 'failed',
		}))
		.sort((a, b) => Number(b.loaded) - Number(a.loaded) || a.id.localeCompare(b.id));
}

/**
 * Billions of parameters, all and active, from LM Studio's `26B-A4B`; else guessed from the file at about a byte each,
 * as most models are quantized; unknown without either.
 */
function paramsOf(m:ModelInfo):HudModelOption['params'] {
	const billions = (n:string, unit:string):number => Number(n) / (unit.toUpperCase() === 'M' ? 1000 : 1);
	const match = /^([\d.]+)([MB])(?:-A([\d.]+)([MB]))?/i.exec(m.params ?? '');
	if (match) {
		const total = billions(match[1], match[2]);
		return { total, active: match[3] ? billions(match[3], match[4]) : total };
	}
	return m.sizeBytes ? { total: m.sizeBytes / 1e9, active: m.sizeBytes / 1e9 } : undefined;
}

/** Unloads every loaded copy of each model LM Studio has whose id `which` picks, and waits until it has. */
export async function unloadLMStudio(which:(id:string)=>boolean):Promise<void> {
	const res = await fetch(`${LM_STUDIO_ROOT}/api/v1/models`).catch(() => undefined);
	const rows = res?.ok ? ((await res.json()) as { models?:{ key:string; loaded_instances?:{ id:string }[] }[] }).models ?? [] : [];
	for (const instance of rows.filter((m) => which(m.key)).flatMap((m) => m.loaded_instances ?? [])) {
		await fetch(`${LM_STUDIO_ROOT}/api/v1/models/unload`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ instance_id: instance.id }),
		}).catch(() => undefined);
	}
}

/** The decision model making NPCs' quick decisions apart from their main model, by name; empty when there is none. */
export function decisionModelName(p:Pick<Prefs, 'inference' | 'systemOne' | 'decisionModel'>):string {
	const own = decisionModelOf(p);
	return SKALDIC_LAYA.match.test(own) ? SKALDIC_LAYA.label : own;
}

export interface DownloadState {
	/** Downloaded already: the browser loads it from disk, or the Llama app lists it. */
	cached:boolean;
	/** On the GPU now, ready to answer: picked alone it is only ready, and loads when a scene needs it. */
	loaded:boolean;
	/** 0 to 1 while it downloads and loads; null otherwise. */
	progress:number | null;
	/** Waits its turn behind another the menu downloads first ({@link prepareModels}). */
	queued:boolean;
	error:string;
}

/** Every model the browser may hold for the game, by URL: the main models, Skaldic Laya, and the speech models. */
const BROWSER_FILES = [...BROWSER_MODELS.map((m) => m.model), SKALDIC_LAYA.model, ...SPEECH_ROWS.map(([, row]) => row.browser.model)];

/** What the model picker shows: the choice in prefs, and the download of each model the browser or the Llama app may get. */
export const inferenceSetup = reactive({
	inference: prefs().inference as InferenceKind,
	browserModel: prefs().browserModel,
	/** The servers the player added, as the prefs keep them. */
	customServers: prefs().customServers,
	/** Why this browser cannot run the models; empty when it can. */
	unsupported: '',
	/**
	 * The biggest model this device runs with room left over for the game, Skaldic Laya and the speech models, or null
	 * when none fits or it cannot tell.
	 */
	recommended: fittingModel(BROWSER_MODELS, gpuMemory(), 1 + BESIDE_GB)?.model ?? null,
	models: Object.fromEntries([...BROWSER_FILES, ...LLAMA_MODELS.map((m) => m.model)].map((m) => [m, { cached: false, loaded: false, progress: null, queued: false, error: '' }])) as { [id:string]:DownloadState },
	/** The browser model picked before was taken up again as the page opened: its download finishing, or its load. */
	resumed: false,
	/** The jobs whose model was picked anew and is still getting ready ({@link switchModel}): what they do waits for it. */
	switching: [] as ModelJob[],
});

watchPrefs((next) => {
	inferenceSetup.inference = next.inference;
	inferenceSetup.browserModel = next.browserModel;
	syncCustomServers(next.customServers);
	inferenceSetup.customServers = next.customServers;
	if (!llamaServer.listed && asksLlamaServer(next)) {
		void askLlamaServer();
	}
});

// A stored browser model the game does not offer is not one to download or load: the one recommended for this device is picked.
if (prefs().browserModel && !BROWSER_MODELS.some((m) => m.model === prefs().browserModel)) {
	setPrefs({ browserModel: inferenceSetup.recommended ?? '' });
}

/** Each listener to {@link watchSpeech}. */
const speechWatchers = new Set<()=>void>();

/** Hear each change of what speech can run on (a speech model downloaded or deleted, the Llama app's server answering or listing other models), until the returned function is called. */
export function watchSpeech(heard:()=>void):()=>void {
	speechWatchers.add(heard);
	return () => speechWatchers.delete(heard);
}

function speechChanged():void {
	speechWatchers.forEach((heard) => heard());
}

void (async () => {
	inferenceSetup.unsupported = await BrowserProvider.unsupported() ?? '';
	// Models the game no longer offers would fill the browser's storage for good, and a full store fails a download.
	await BrowserProvider.shared.keepOnly([...BROWSER_MODELS.map((m) => m.model), SKALDIC_LAYA.model, ...SPEECH_FILES]).catch(() => undefined);
	// Downloads stay deletable even when models cannot run here.
	for (const m of BROWSER_FILES) {
		await checkCached(m);
	}
	speechChanged();
	resumeBrowserModel();
})();
if (asksLlamaServer(prefs())) {
	void askLlamaServer();
}
syncCustomServers(prefs().customServers);
for (const picked of new Set([prefs().inference, prefs().hears, prefs().speaks].filter(isCustomServerID))) {
	// A server removed while another page had it picked is no longer one to run models on.
	if (prefs().customServers.some((server) => server.id === picked)) {
		void askServer(picked);
	}
	else {
		setPrefs(unpickServer(prefs(), picked));
	}
}

/**
 * Whether the Llama app's server is asked what it serves without the player asking: always through the page's own
 * server, and asked straight (which makes the browser ask the player's leave first) once NPCs think on it or speech may
 * run on it.
 */
export function asksLlamaServer(choice:Pick<Prefs, 'inference' | SpeechJob>):boolean {
	return LLAMA_ROOT.startsWith('/') || choice.inference === 'llama' || SPEECH_ROWS.some(([job]) => choice[job] === 'auto' || choice[job] === 'llama');
}

/**
 * Takes up the browser model picked before, so it need not be picked again: a download left unfinished goes on, and
 * the one model downloaded loads into memory. With others downloaded too, which to load is left to the picker.
 */
function resumeBrowserModel():void {
	const { inference, browserModel } = prefs();
	const state = inferenceSetup.models[browserModel];
	if (inference !== 'browser' || !state || inferenceSetup.unsupported) {
		return;
	}
	const downloaded = BROWSER_MODELS.filter((m) => inferenceSetup.models[m.model].cached);
	if (!state.cached || (downloaded.length === 1 && downloaded[0].model === browserModel)) {
		inferenceSetup.resumed = true;
		void useBrowserModel(browserModel);
	}
}

/** The speech job whose browser model is `model`, if it is one. */
function speechRowOf(model:string):SpeechJobRow | undefined {
	return SPEECH_ROWS.find(([, row]) => row.browser.model === model)?.[1];
}

/** The files `model` is kept as: a speech model's projector beside it. */
function filesOf(model:string):string[] {
	const speech = speechRowOf(model);
	return speech ? [model, speech.browser.mmproj] : [model];
}

async function checkCached(model:string):Promise<void> {
	const state = inferenceSetup.models[model];
	if (state) {
		// The browser keeps every engine's downloads in one store.
		const cached = await Promise.all(filesOf(model).map((file) => BrowserProvider.shared.isCached(file).catch(() => false)));
		state.cached = cached.every(Boolean);
	}
}

/**
 * The page's engine for `model`: Skaldic Laya's own, a speech model's own (its projector set beside it), or the main
 * models' shared one.
 */
function engineOf(model:string):BrowserProvider {
	if (model === SKALDIC_LAYA.model) {
		return BrowserProvider.decisions;
	}
	const speech = speechRowOf(model);
	if (!speech) {
		return BrowserProvider.shared;
	}
	const engine = BrowserProvider.speechEngine(model);
	engine.configureProjector(model, speech.browser.mmproj);
	return engine;
}

/**
 * What NPCs think with, and where: a browser model by its name, else the model their server runs, as the director
 * resolved it (`activeModel`, empty until it has).
 */
export function thinksWith(activeModel:string):string {
	const name = mainModelName(activeModel);
	if (inferenceSetup.inference === 'browser') {
		return `${name} · in your browser`;
	}
	const server = MODEL_SERVERS[inferenceSetup.inference].name;
	return name ? `${name} · ${server}` : server;
}

/** The model NPCs think with, by name: the browser model's, or the one their server runs (empty until it is known). */
export function mainModelName(activeModel:string):string {
	if (inferenceSetup.inference === 'browser') {
		return browserModel(inferenceSetup)?.label ?? inferenceSetup.browserModel;
	}
	return inferenceSetup.inference === 'llama' ? modelName(activeModel) : activeModel;
}

/** The offered browser model NPCs think with, if they think in the browser. */
function browserModel(setup:Pick<Prefs, 'inference' | 'browserModel'>):BrowserModel | undefined {
	return setup.inference === 'browser' ? BROWSER_MODELS.find((m) => m.model === setup.browserModel) : undefined;
}

/** The downloads under way, by model: what Cancel stops. */
const underWay = new Map<string, ModelDownload>();

/** Stops `model`'s download; a picked model goes back to the last one picked, as on any failed download. */
export function cancelDownload(model:string):void {
	underWay.get(model)?.cancel();
}

/** Shows `download` on `model`'s row and tab, wherever it started. */
export function showDownload(model:string, download:ModelDownload):void {
	const state = inferenceSetup.models[model];
	if (!state) {
		return;
	}
	state.error = '';
	underWay.set(model, download);
	const ended = ():void => {
		if (underWay.get(model) === download) {
			underWay.delete(model);
		}
	};
	download.subscribe({
		next: (p) => {
			state.progress = p.progress;
		},
		complete: () => {
			ended();
			const isNew = !state.cached;
			state.progress = null;
			state.cached = true;
			// The main models share one engine: loading one unloads the last. Laya and the speech models run on their own.
			if (BROWSER_MODELS.some((m) => m.model === model)) {
				for (const m of BROWSER_MODELS) {
					inferenceSetup.models[m.model].loaded = m.model === model;
				}
			}
			state.loaded = true;
			if (isNew && speechRowOf(model)) {
				speechChanged();
			}
		},
		error: (err) => {
			ended();
			state.progress = null;
			// Canceled is not a failure: nothing to show.
			state.error = download.canceled ? '' : errorText(err);
			// It may have got far enough to leave files behind.
			void checkCached(model);
		},
	});
}

/**
 * Makes `model` the one NPCs think with, then downloads it unless the browser has it and loads it. Picked first, so
 * a running scene's director starts this same download and its thoughts wait for it. A failed one picks the last again.
 */
async function useBrowserModel(model:string):Promise<boolean> {
	const { inference, browserModel } = prefs();
	setPrefs({ inference: 'browser', browserModel: model });
	try {
		await loadBrowserModel(model, prefs());
		return true;
	}
	catch {
		setPrefs({ inference, browserModel });
		return false;
	}
}

/** Readies `model`, downloaded into the Llama app or loaded in the browser as `choice` will run it; rejects when that fails. */
function readyModel(model:string, choice:Prefs):Promise<void> {
	// A download already under way, from a tile or a scene, is joined rather than started again.
	const running = underWay.get(model);
	if (running) {
		return running.done;
	}
	if (!llamaModelOf(model)) {
		return loadBrowserModel(model, choice);
	}
	const download = llamaDownload(model);
	showDownload(model, download);
	return download.done;
}

/**
 * Downloads `model` into the Llama app: its server fetches it from Hugging Face, its projector beside it, and tells how
 * far it has come. Canceled, it stops and drops what it fetched; finished, the server is listed again.
 */
function llamaDownload(model:string):ModelDownload {
	const gb = llamaModelOf(model)?.downloadGB ?? 0;
	return new ModelDownload(async (report, signal) => {
		const res = await fetch(`${LLAMA_ROOT}/models`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model }), signal });
		if (!res.ok) {
			throw new Error(`The Llama app could not download it: ${await res.text()}`);
		}
		signal.addEventListener('abort', () => {
			void fetch(`${LLAMA_ROOT}/models?model=${encodeURIComponent(model)}`, { method: 'DELETE' }).catch(() => undefined);
		});
		// Asked after the download starts, the server tells its latest event first: the end, for a download that ended at once.
		const events = await fetch(`${LLAMA_ROOT}/models/sse`, { signal });
		for await (const event of serverEvents(events)) {
			if (event.model?.toLowerCase() !== model.toLowerCase()) {
				continue;
			}
			if (event.event === 'download_progress') {
				const files = Object.values(event.data ?? {}) as { done:number; total:number }[];
				const total = Math.max(sumBy(files, (f) => f.total), gb * 1e9);
				report({ progress: sumBy(files, (f) => f.done) / total, text: '' });
			}
			else if (event.event === 'download_finished') {
				await askLlamaServer();
				return;
			}
			else if (event.event === 'download_failed') {
				throw new Error('The Llama app could not download it');
			}
		}
		throw new Error('The Llama app stopped answering');
	});
}

/** One event the Llama app's server tells of its models. */
interface ModelEvent {
	model?:string;
	event?:string;
	data?:{ readonly [key:string]:unknown };
}

/** The events of a server-sent event stream, each one's `data` read as JSON, until it ends. */
async function* serverEvents(res:Response):AsyncGenerator<ModelEvent> {
	const reader = res.body?.pipeThrough(new TextDecoderStream()).getReader();
	let buffer = '';
	try {
		for (let read = await reader?.read(); read && !read.done; read = await reader?.read()) {
			buffer += read.value;
			const blocks = buffer.split(/\r?\n\r?\n/);
			buffer = blocks.pop() ?? '';
			for (const block of blocks) {
				const name = /^event:\s*(.*)$/m.exec(block)?.[1];
				const data = block.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5)).join('\n');
				const event = (data ? JSON.parse(data) : {}) as ModelEvent;
				yield { ...event, event: event.event ?? name };
			}
		}
	}
	finally {
		// Read no further: the stream stays open as long as the server runs.
		void reader?.cancel().catch(() => undefined);
	}
}

/** Downloads `model` unless the browser has it, and loads it on its engine, set up as `choice` will run it; rejects when that fails. */
function loadBrowserModel(model:string, choice:Prefs):Promise<void> {
	if (BROWSER_MODELS.some((m) => m.model === model)) {
		// As a scene will run it, so starting one does not load it again.
		const { reasoning, ...settings } = menuModel(choice);
		BrowserProvider.shared.configureModel(model, { ...settings, sampling: { ...recommendedSampling(model, reasoning), ...settings.sampling }, enableReasoning: reasoning });
	}
	const download = engineOf(model).download(model);
	showDownload(model, download);
	return download.done;
}

/**
 * Deletes `model`'s download from the browser, a speech model's projector with it, unloading it first. What the menu
 * runs on it is unpicked, so nothing downloads it again: NPCs thinking with a main model go back to the Llama app, Skaldic
 * Laya leaves quick decisions to the main model, and a speech model is simply not run.
 */
export async function deleteBrowserModel(model:string):Promise<void> {
	if (prefs().browserModel === model) {
		setPrefs({ inference: 'llama', browserModel: '' });
	}
	if (model === SKALDIC_LAYA.model && prefs().decisionModel === model) {
		setPrefs({ decisionModel: '' });
	}
	const state = inferenceSetup.models[model];
	const engine = engineOf(model);
	try {
		for (const file of filesOf(model)) {
			await engine.delete(file);
		}
		state.cached = false;
		state.loaded = false;
		state.error = '';
	}
	catch (err:unknown) {
		state.error = errorText(err);
	}
	if (speechRowOf(model)) {
		speechChanged();
	}
}

/** What the model picker picks: every pref that says which model does which job, and where. */
export type ModelChoice = Pick<Prefs, 'inference' | 'browserModel' | 'model' | 'systemOne' | 'decisionModel' | SpeechJob | 'hearsModel' | 'speaksModel'>;

/** Where speech `job` runs, as `choice` says: `auto` runs on the Llama app's server while it answers with the model, else in the browser. */
export function speechSourceOf(choice:Pick<Prefs, SpeechJob | SpeechJobRow['modelPref']>, job:SpeechJob):Exclude<SpeechSource, 'auto'> {
	const source = choice[job];
	if (source !== 'auto') {
		return source;
	}
	return isOnLlama(choice, SPEECH_JOBS[job]) ? 'llama' : 'browser';
}

/**
 * The model speech `job` runs on where `choice` puts it on a server: the one picked, else on the Llama app the game's
 * own, and on a server the player added the first it lists that says it can; empty where there is none.
 */
export function speechModelOf(choice:Pick<Prefs, SpeechJob | SpeechJobRow['modelPref']>, job:SpeechJob):string {
	const row = SPEECH_JOBS[job];
	const source = speechSourceOf(choice, job);
	if (source === 'llama') {
		return choice[row.modelPref] || row.serverModel;
	}
	if (!isCustomServerID(source)) {
		return '';
	}
	return choice[row.modelPref] || (MODEL_SERVERS[source]?.models.find((m) => m.modalities && canDo(m, job))?.id ?? '');
}

/** What {@link menuSpeech} gives. */
export interface MenuSpeech {
	browser:{ [role:string]:ModelSpec };
	/** The speech models on each server, by its kind, then by role. */
	servers:{ [server:string]:{ [role:string]:ModelSpec } };
	/** The model that hears on the Llama app's server, on an engine of its own (`serverHearing`). */
	hearing?:ModelSpec;
}

/**
 * The speech models the menu picked that can run now, by where: the browser's once downloaded (nothing downloads while
 * a scene runs), a server's while it answers with them.
 */
export function menuSpeech(p:Prefs):MenuSpeech {
	const speech:MenuSpeech = { browser: {}, servers: {} };
	for (const [job, row] of SPEECH_ROWS) {
		const source = speechSourceOf(p, job);
		const id = speechModelOf(p, job);
		if (source === 'browser' && inferenceSetup.models[row.browser.model].cached && !inferenceSetup.unsupported) {
			speech.browser[row.role] = { id: row.browser.model, mmproj: row.browser.mmproj, [row.flag]: true };
		}
		else if (source === 'llama' && job === 'hears' && isOnLlama(p, row)) {
			// The Llama app hears through its chat route, which takes the clip's language.
			speech.hearing = { id, [row.flag]: true };
		}
		else if ((source === 'llama' && isOnLlama(p, row)) || (isCustomServerID(source) && isServing(MODEL_SERVERS[source], id))) {
			(speech.servers[source] ??= {})[row.role] = { id, [row.flag]: true };
		}
	}
	return speech;
}

/** Whether `server` answers and lists model `id`. */
function isServing(server:ModelServer | undefined, id:string):boolean {
	return !!server?.answering && server.models.some((m) => m.id === id);
}

/** The prefs that say which model does each job, and where. */
export const JOB_PREFS:{ readonly [job in ModelJob]:readonly (keyof ModelChoice)[] } = {
	thinks: ['inference', 'model', 'browserModel'],
	decides: ['systemOne', 'decisionModel'],
	hears: ['hears', 'hearsModel'],
	speaks: ['speaks', 'speaksModel'],
};

/** The prefs of `choice` that say which model does `job`. */
export function jobPicks(choice:ModelChoice, job:ModelJob):Partial<ModelChoice> {
	return Object.fromEntries(JOB_PREFS[job].map((key) => [key, choice[key]])) as Partial<ModelChoice>;
}

/** Whether `choice` picks another model for `job` than the menu runs: a pref that does not count where the job runs (the browser model while it thinks on a server) is no change. */
export function picksAnew(choice:ModelChoice, job:ModelJob):boolean {
	return jobModel(choice, job) !== jobModel(prefs(), job);
}

/** Which model `choice` runs `job` on, and where, as one word. */
function jobModel(choice:ModelChoice, job:ModelJob):string {
	switch (job) {
		case 'thinks': return `${choice.inference}:${choice.inference === 'browser' ? choice.browserModel : choice.model}`;
		case 'decides': return `${choice.systemOne}:${decisionModelOf(choice)}`;
		default: return `${choice[job]}:${choice[job] === 'llama' || isCustomServerID(choice[job]) ? choice[SPEECH_JOBS[job].modelPref] : ''}`;
	}
}

/** The model `choice` runs `job` on that is readied ahead of its first use: one in the browser, or one the Llama app lacks. */
function jobDownload(choice:ModelChoice, job:ModelJob):string | undefined {
	switch (job) {
		case 'thinks': return choice.inference === 'browser' ? browserModel(choice)?.model : llamaOffer(choice.inference === 'llama' ? choice.model : '')?.model;
		case 'decides': return decisionModelOf(choice) === SKALDIC_LAYA.model ? SKALDIC_LAYA.model : undefined;
	}
	const source = speechSourceOf(choice, job);
	return source === 'browser' ? SPEECH_JOBS[job].browser.model : llamaOffer(source === 'llama' ? speechModelOf(choice, job) : '')?.model;
}

/** The models `choice` runs on that are readied ahead of their first use, in the order they are: the main model, Skaldic Laya, the speech models. */
export function downloadsOf(choice:ModelChoice):string[] {
	return MODEL_JOBS.map((job) => jobDownload(choice, job)).filter((m):m is string => !!m);
}

/** Each job's latest switch: an earlier one still under way neither ends the job's wait nor takes the pick back. */
const switchTurns:{ [job in ModelJob]?:number } = {};

/**
 * Makes `choice`'s model for `job` the menu's at once, and readies it: a browser model downloads and loads, an LM Studio
 * one loads (a llama.cpp server loads its own as first asked). Until it is ready the job is
 * {@link inferenceSetup.switching}, so a scene holds its minds while they wait on it ({@link isSwitchingMinds}); a
 * speech model joins only once it is on disk, so speech waits on its own. A model that fails, or is canceled, gives the
 * job back to the one before. True once ready.
 */
export async function switchModel(choice:ModelChoice, job:ModelJob):Promise<boolean> {
	const turn = (switchTurns[job] ?? 0) + 1;
	switchTurns[job] = turn;
	const before = prefs();
	const replaced = jobDownload(before, job);
	if (replaced && replaced !== jobDownload(choice, job)) {
		cancelDownload(replaced);
	}
	setPrefs(jobPicks(choice, job));
	if (!inferenceSetup.switching.includes(job)) {
		inferenceSetup.switching.push(job);
	}
	const ready = await readyJob(prefs(), job);
	if (switchTurns[job] !== turn) {
		return ready;
	}
	inferenceSetup.switching = inferenceSetup.switching.filter((j) => j !== job);
	if (!ready) {
		setPrefs(jobPicks(before, job));
	}
	return ready;
}

/** Downloads and loads `job`'s model as `p` picks it, where it can be readied ahead of its first use: true once it is. */
async function readyJob(p:Prefs, job:ModelJob):Promise<boolean> {
	const download = jobDownload(p, job);
	if (download) {
		return readyModel(download, p).then(() => true, () => false);
	}
	if (p.inference !== 'lmstudio' || job === 'hears' || job === 'speaks') {
		return true;
	}
	if (job === 'thinks') {
		return loadLMStudio('main');
	}
	const decider = decisionModelOf(p);
	return !decider || decider === p.model || loadLMStudio('local');
}

/** Whether a model the minds think or decide with is getting ready: they hold until it is. */
export function isSwitchingMinds():boolean {
	return inferenceSetup.switching.some((job) => job === 'thinks' || job === 'decides');
}

/** Downloads and loads `job`'s model as `choice` picks it, alone, where the browser or the Llama app lacks it: true once it is ready. */
export function prepareJob(choice:ModelChoice, job:ModelJob):Promise<boolean> {
	const model = jobDownload(choice, job);
	return model ? readyModel(model, { ...prefs(), ...choice }).then(() => true, () => false) : Promise.resolve(true);
}

/**
 * Downloads every model `choice` runs on that the browser or the Llama app lacks, loading each in the browser, one after another, so all are
 * ready before a scene starts: true once they are. A failure stops the rest.
 */
export async function prepareModels(choice:ModelChoice):Promise<boolean> {
	const models = downloadsOf(choice).filter((m) => !inferenceSetup.models[m].loaded);
	models.forEach((m) => {
		inferenceSetup.models[m].queued = true;
	});
	try {
		for (const m of models) {
			inferenceSetup.models[m].queued = false;
			await readyModel(m, { ...prefs(), ...choice });
		}
		return true;
	}
	catch {
		return false;
	}
	finally {
		models.forEach((m) => {
			inferenceSetup.models[m].queued = false;
		});
	}
}

/** How a job's model stands: not running, to download, waiting, downloading, loading, ready to load, running, or failed. */
export type JobStatus = 'off' | 'missing' | 'queued' | 'downloading' | 'loading' | 'ready' | 'loaded' | 'failed';

/** A job's model as the picker shows it on its tab and in the summary. */
export interface JobState {
	/** The model's name. */
	label:string;
	status:JobStatus;
	/** 0 to 1 while it downloads. */
	progress:number;
	/** Gigabytes to download, for a model the browser or the Llama app lacks, until it has it. */
	downloadGB:number;
	/** Why it failed, is off or waits, in a few words. */
	note:string;
	/** The job whose model this one runs on (Deciding on the thinking model): it gets ready as that one does. */
	with?:ModelJob;
}

/** Whether a job in `state` needs nothing more before a scene starts. */
export function isJobReady(state:JobState):boolean {
	return state.status === 'off' || state.status === 'ready' || state.status === 'loaded';
}

/** `model` (`downloadGB` to download) in the browser, as its download stands. */
function browserJob(label:string, model:string, downloadGB:number):JobState {
	if (inferenceSetup.unsupported) {
		return { label, progress: 0, downloadGB: 0, status: 'failed', note: inferenceSetup.unsupported.split('\n')[0] };
	}
	return downloadJob(label, model, downloadGB);
}

/** `model` (`downloadGB` to download), in the browser or the Llama app, as its download stands. */
function downloadJob(label:string, model:string, downloadGB:number):JobState {
	const state = inferenceSetup.models[model];
	const base = { label, progress: 0, downloadGB: 0, note: '' };
	if (state.progress !== null) {
		// Past the last byte it loads; a model read from disk loads from the start.
		return state.cached || state.progress >= 1 ? { ...base, status: 'loading' } : { ...base, status: 'downloading', progress: state.progress, downloadGB };
	}
	if (state.error) {
		return { ...base, status: 'failed', note: state.error.split(/(?<=\.)\s/)[0] };
	}
	if (state.queued) {
		return { ...base, status: 'queued', downloadGB: state.cached ? 0 : downloadGB };
	}
	if (state.loaded) {
		return { ...base, status: 'loaded' };
	}
	return state.cached ? { ...base, status: 'ready' } : { ...base, status: 'missing', downloadGB };
}

/** A server's model as the server last listed it: `id`, or its own pick when empty. */
function serverJob(server:ModelServer, label:string, id:string):JobState {
	const base = { label, progress: 0, downloadGB: 0, note: '' };
	if (server.error) {
		return { ...base, status: 'failed', note: server.error.split(/(?<=\.)\s/)[0] };
	}
	if (server.loading) {
		return { ...base, status: 'loading' };
	}
	if (server.listed && !server.listing && !server.answering) {
		return { ...base, status: 'failed', note: `${upperFirst(server.inSentence)} ${server.refusesPage ? 'refuses this page: turn on its CORS' : 'is not answering'}` };
	}
	if (server.listed && !server.listing && server.models.length === 0) {
		return { ...base, status: 'failed', note: `${upperFirst(server.inSentence)} has no models` };
	}
	const listed = server.models.find((m) => (id ? m.id === id : m.loaded && !m.decision));
	if (id && !listed && server.listed && !server.listing) {
		return { ...base, status: 'failed', note: `Not in ${server.inSentence}` };
	}
	if (listed?.failed) {
		return { ...base, status: 'failed', note: failedToLoad(server) };
	}
	return { ...base, status: listed?.loaded ? 'loaded' : 'ready' };
}

/** What the picker says of a model `server` lists as failed to load: most often too long a context for the memory there is. */
function failedToLoad(server:ModelServer):string {
	return `Failed to load in ${server.inSentence}: set its context lower there, e.g. 4096`;
}

/** A Llama app model's quantization, after its name (`:Q8_0`). */
const QUANT = /:((?:I?Q|BF|F)\d\w*)$/i;

/**
 * `id` as the menus name it: the demo's own name for a model it offers, else the name after its publisher, without the
 * Llama app's `-GGUF` and quantization (`ggml-org/Ears-1B-GGUF:Q8_0` is `Ears-1B`).
 */
export function modelName(id:string):string {
	const own = LLAMA_MODELS.find((m) => m.model.toLowerCase() === id.toLowerCase());
	return own?.label ?? id.slice(id.lastIndexOf('/') + 1).replace(QUANT, '').replace(/-GGUF$/i, '');
}

/** `id`'s quantization as the Llama app names it (`Q8_0`); empty for none. */
export function quantOf(id:string):string {
	return QUANT.exec(id)?.[1] ?? '';
}

/** Whether `m` can do `job`, as its server says what it takes in and gives out: hearing takes audio, speaking gives it, thinking and deciding write text alone. One its server says nothing of may do any. */
export function canDo(m:HudModelOption, job:ModelJob):boolean {
	if (!m.modalities) {
		return true;
	}
	switch (job) {
		case 'hears': return m.modalities.input.includes('audio');
		case 'speaks': return m.modalities.output.includes('audio');
		default: return !m.modalities.output.includes('audio');
	}
}

/** How job `job`'s model stands, as `choice` picks it. */
export function jobState(choice:ModelChoice, job:ModelJob):JobState {
	const off = { label: 'Off', status: 'off', progress: 0, downloadGB: 0, note: '' } as const;
	if (job === 'thinks') {
		const offer = choice.inference === 'llama' ? llamaOffer(choice.model) : undefined;
		if (offer) {
			return downloadJob(offer.label, offer.model, offer.downloadGB);
		}
		if (choice.inference !== 'browser') {
			const server = MODEL_SERVERS[choice.inference];
			return serverJob(server, choice.model ? modelName(choice.model) : `${upperFirst(server.inSentence)}'s pick`, choice.model);
		}
		const picked = BROWSER_MODELS.find((m) => m.model === choice.browserModel);
		return picked ? browserJob(picked.label, picked.model, picked.downloadGB) : { ...off, label: 'No model', status: 'missing', note: 'Pick a model' };
	}
	if (job === 'decides') {
		if (choice.systemOne !== 'local') {
			return choice.systemOne === 'jev' ? { ...off, label: 'Jev (hosted)', status: 'ready' } : off;
		}
		const decider = decisionModelOf(choice);
		if (decider === SKALDIC_LAYA.model) {
			return browserJob(SKALDIC_LAYA.label, SKALDIC_LAYA.model, SKALDIC_LAYA.sizeGB);
		}
		if (!decider || decider === choice.model || choice.inference === 'browser') {
			// It decides with the thinking model, so it stands as that model does, its download counted under Thinking alone.
			const thinking = jobState(choice, 'thinks');
			return { ...thinking, label: 'Same as thinking', downloadGB: 0, with: 'thinks', note: thinking.status === 'missing' || thinking.status === 'queued' ? 'With Thinking' : thinking.note };
		}
		return serverJob(MODEL_SERVERS[choice.inference], modelName(decider), decider);
	}
	const row = SPEECH_JOBS[job];
	const source = speechSourceOf(choice, job);
	if (source === 'off') {
		return off;
	}
	if (source === 'browser') {
		return browserJob(row.browser.label, row.browser.model, row.browser.downloadGB);
	}
	const id = speechModelOf(choice, job);
	if (isCustomServerID(source)) {
		const server = MODEL_SERVERS[source];
		return id ? serverJob(server, modelName(id), id) : { ...off, label: 'No model', status: 'failed', note: `${upperFirst(server.inSentence)} lists no model that ${job === 'hears' ? 'hears' : 'speaks'}` };
	}
	if (!llamaServer.answering) {
		return { ...off, label: modelName(id), status: 'failed', note: `${upperFirst(llamaServer.inSentence)} is not answering` };
	}
	const offer = llamaOffer(id);
	if (offer) {
		return downloadJob(offer.label, offer.model, offer.downloadGB);
	}
	if (llamaListed(id)?.failed) {
		return { ...off, label: modelName(id), status: 'failed', note: failedToLoad(llamaServer) };
	}
	return isOnLlama(choice, row) ? { ...off, label: modelName(id), status: 'ready' } : { ...off, label: modelName(id), status: 'failed', note: `Not in ${llamaServer.inSentence}` };
}

/** An error's message, as a model's button and its tooltip show it. */
function errorText(err:unknown):string {
	return err instanceof Error ? err.message : String(err);
}

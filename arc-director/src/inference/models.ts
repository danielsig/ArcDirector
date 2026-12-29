import { isRecord } from '../json.js';
import { loadedCopies, readLoadConfig, type HttpLoadConfig } from './load-config.js';
import type { Sampling } from './provider.js';
import { getOrAdd, maxBy } from '../utils/collections.js';

export enum ReasoningOff {
	NoThink = 'no_think',
	Strength = 'strength',
}

export interface ModelTier {
	id:string;
	reasoning?:boolean;
	/** How to shrink CoT when `enableReasoning` is false. Default `no_think`. */
	reasoningOff?:ReasoningOff;
}

/** Reasoning-off hints. Not a model preference; `modelGrade` picks the default. */
export const MODEL_TIERS:ModelTier[] = [
	/** Harmony reasoning-off. Not chosen unless a catalog id contains this string. */
	{ id: 'harmony/think-off', reasoning: true, reasoningOff: ReasoningOff.Strength },
];

export const PREFERRED_MODELS = MODEL_TIERS
	.filter((t) => t.reasoningOff !== ReasoningOff.Strength)
	.map((t) => t.id);

/** Public LM Studio reasoning settings. Sending any other value errors. */
export const REASONING_OPTIONS = ['off', 'on', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const;
export type ReasoningOption = typeof REASONING_OPTIONS[number];

export interface ModelInfo {
	id:string;
	state?:string;
	type?:string;
	loaded?:boolean;
	/** Host/catalog: this id accepts image parts. `false` wins over the id heuristic. */
	vision?:boolean;
	/** From `capabilities.reasoning`. Absent when the catalog does not expose it. */
	reasoning?:{
		allowed:ReasoningOption[];
		default?:ReasoningOption;
	};
	/** File size, from the native catalog. */
	sizeBytes?:number;
	/** How many parameters, as the native catalog writes it: `421M`, `4B`, `26B-A4B` (26 billion, 4 billion active). */
	params?:string;
	/** From `capabilities.trained_for_tool_use`. */
	toolUse?:boolean;
	/** The native catalog's `architecture` (`gemma4`, `modern-bert`). */
	architecture?:string;
	/** The most context the model takes, from the native catalog. */
	maxContextLength?:number;
	/** The native catalog's `format`, which decides the engine it runs on: `gguf` on llama.cpp, `mlx` on Apple's. */
	format?:string;
	/** It is known to be a mixture of experts, by its architecture, its params or how a copy is loaded. */
	isMixtureOfExperts?:boolean;
	/** The settings of its loaded copy (the first, with more), from the native catalog. */
	loadedConfig?:HttpLoadConfig;
	/** What it takes in and gives out (`text`, `image`, `audio`), from the catalog's `architecture` where it says. */
	modalities?:ModelModalities;
}

/** What a model takes in and gives out: `text`, `image`, `audio`. */
export interface ModelModalities {
	input:readonly string[];
	output:readonly string[];
}

export function isVisionModel(model:ModelInfo | string):boolean {
	if (typeof model === 'string') {
		return visionNameHint(model);
	}
	if (model.vision === false) {
		return false;
	}
	if (model.vision === true) {
		return true;
	}
	if (model.type && /vlm|vision/i.test(model.type)) {
		return true;
	}
	return visionNameHint(model.id);
}

function visionNameHint(id:string):boolean {
	return /vlm|\bvision\b|-vl-|llava|moondream|pixtral|internvl|qwen2-vl|qwen2\.5-vl|qwen3-vl/i.test(id);
}

export function isEmbeddingModel(model:ModelInfo):boolean {
	return model.type === 'embeddings' || /embed/i.test(model.id);
}

function matchingTier(id:string):ModelTier | undefined {
	const lower = id.toLowerCase();
	return MODEL_TIERS.find((t) => {
		const name = t.id.toLowerCase();
		return lower === name || lower.endsWith(name) || lower.includes(name);
	});
}

export function isReasoningModel(id:string):boolean {
	if (matchingTier(id)?.reasoning === true) {
		return true;
	}
	return reasoningOffMode(id) === ReasoningOff.NoThink;
}

export function reasoningOffMode(id:string):ReasoningOff | undefined {
	const row = matchingTier(id);
	if (row?.reasoning) {
		return row.reasoningOff ?? ReasoningOff.NoThink;
	}
	if (row) {
		return undefined;
	}
	// Hybrid Qwen3 takes /no_think; its Instruct and Thinking splits (2507 on) never or always think, and ignore it.
	if (/qwen3|qwq/i.test(id) && !/instruct|thinking/i.test(id)) {
		return ReasoningOff.NoThink;
	}
	return undefined;
}

/**
 * Whether `id`'s template opens a reasoning block on every reply, whatever `enable_thinking` says: Qwen3's Thinking split
 * (2507 on) and QwQ. With reasoning off, only a closed reasoning block before its answer keeps it from thinking.
 */
export function alwaysReasons(id:string):boolean {
	return /qwq|qwen3.*thinking/i.test(id);
}

/**
 * How a template marks reasoning: what opens and closes it, and the whole of it around `text` (`''` for empty reasoning).
 * `tokens`: the one token that opens it and the one that closes it, where each is one token of the family's vocabulary.
 */
export interface ReasoningTags { open:string; close:string; reasoning:(text:string)=>string; tokens?:{ open:string; close:string } }

/** `<name>` tags, which Qwen3, QwQ, DeepSeek R1 and Phi-4 reasoning write their reasoning in; `<think>` and `</think>` are one token each. */
export function reasoningTags(name = 'think'):ReasoningTags {
	return { open: `<${name}>`, close: `</${name}>`, reasoning: (text) => `<${name}>\n${text}\n</${name}>\n\n`, ...name === 'think' ? { tokens: { open: '<think>', close: '</think>' } } : {} };
}

/**
 * The families that do not write `<think>`, as their chat templates (on Hugging Face) write reasoning: Gemma 4's
 * thought channel, Harmony's analysis channel (gpt-oss), Muse's message to itself. Reasoning is followed by the
 * answer's own header, which the model writes. First match on a model id wins.
 */
const REASONING_TAGS:{ match:RegExp; tags:ReasoningTags }[] = [
	{ match: /gemma-?4/i, tags: { open: '<|channel>thought', close: '<channel|>', reasoning: (text) => `<|channel>thought\n${text && `${text}\n`}<channel|>`, tokens: { open: '<|channel>', close: '<channel|>' } } },
	{ match: /gpt-oss|harmony/i, tags: { open: '<|channel|>analysis<|message|>', close: '<|end|>', reasoning: (text) => `<|channel|>analysis<|message|>${text}<|end|>` } },
	{ match: /muse/i, tags: { open: '<|start|>assistant to=self<|message|>', close: '<|eom|>', reasoning: (text) => ` to=self<|message|>${text}<|eom|>` } },
];

/** Every family's reasoning tags, `<think>` last: what a template is searched for, and what shown reasoning is cleaned of. */
export const FAMILY_TAGS:ReasoningTags[] = [...REASONING_TAGS.map((row) => row.tags), reasoningTags()];

/**
 * The GBNF that lets `id`'s reasoning through ahead of an answer held to a grammar: its block, optional, from the token that
 * opens it to the one that closes it, any tokens between. Undefined where no rule can: a family whose reasoning ends in
 * several tokens (Harmony, Muse), or a template that opens the block itself ({@link alwaysReasons}), so the model
 * starts inside it.
 */
export function reasoningGrammar(id:string):string | undefined {
	const { tokens } = reasoningTagsOf(id);
	return tokens && !alwaysReasons(id) ? `(${tokens.open} !${tokens.close}* ${tokens.close})?` : undefined;
}

/**
 * Whether `id` is known by its name to reason in tags: a family with tags of its own (Gemma 4, Harmony, Muse), or one
 * that writes `<think>` (Qwen3, QwQ).
 */
export function reasonsInTags(id:string):boolean {
	return REASONING_TAGS.some((row) => row.match.test(id)) || isReasoningModel(id) || alwaysReasons(id);
}

/** How `id`'s family writes reasoning: for when its template cannot be read. */
export function reasoningTagsOf(id:string):ReasoningTags {
	return REASONING_TAGS.find((row) => row.match.test(id))?.tags ?? reasoningTags();
}

/**
 * What each family's makers say to sample it with, first match wins. Qwen3 splits by reasoning: its reasoning mode
 * runs cooler and wider than its instruct mode. Fine-tunes keep their base's settings.
 */
const RECOMMENDED_SAMPLING:{ match:RegExp; reasoning?:boolean; sampling:Sampling }[] = [
	{ match: /gemma/i, sampling: { temperature: 1, topP: 0.95, topK: 64 } },
	{ match: /qwq/i, sampling: { temperature: 0.6, topP: 0.95, topK: 40 } },
	{ match: /qwen3.*instruct/i, sampling: { temperature: 0.7, topP: 0.8, topK: 20 } },
	{ match: /qwen3/i, reasoning: false, sampling: { temperature: 0.7, topP: 0.8, topK: 20 } },
	{ match: /qwen3/i, sampling: { temperature: 0.6, topP: 0.95, topK: 20 } },
	{ match: /qwen2\.5/i, sampling: { temperature: 0.7, topP: 0.8, topK: 20 } },
	{ match: /gpt-oss/i, sampling: { temperature: 1, topP: 1 } },
	{ match: /deepseek-r1/i, sampling: { temperature: 0.6, topP: 0.95 } },
	{ match: /magistral/i, sampling: { temperature: 0.7, topP: 0.95 } },
	{ match: /mistral-small|devstral/i, sampling: { temperature: 0.15 } },
	{ match: /llama-?3/i, sampling: { temperature: 0.6, topP: 0.9 } },
	{ match: /phi-?4.*reasoning/i, sampling: { temperature: 0.8, topP: 0.95, topK: 50 } },
];

/**
 * Whether `id` was trained on ArcDirector's own prompts (a Skaldic model). Such a model only ever read the compact
 * prompt and wrote JSON Arcs, so its minds get just those, whatever the host asks.
 */
export function trainedOnArcDirector(id:string):boolean {
	return /skaldic/i.test(id);
}

/**
 * The sampling `id`'s makers recommend, reasoning or not (Qwen3 differs by mode); `undefined` for a family this
 * library does not know. What a model spec without `sampling` runs with.
 */
export function recommendedSampling(id:string, reasoning?:boolean):Sampling | undefined {
	const reasons = alwaysReasons(id) || reasoning === true;
	const row = RECOMMENDED_SAMPLING.find((r) => r.match.test(id) && (r.reasoning === undefined || r.reasoning === reasons));
	return row && { ...row.sampling };
}

export function isLoadedModel(model:ModelInfo):boolean {
	if (model.loaded === true) {
		return true;
	}
	const state = model.state?.toLowerCase();
	return state === 'loaded' || state === 'ready';
}

function isReasoningOption(value:unknown):value is ReasoningOption {
	return typeof value === 'string' && (REASONING_OPTIONS as readonly string[]).includes(value);
}

function rowReasoning(row:{ [key:string]:unknown }):ModelInfo['reasoning'] {
	const caps = isRecord(row.capabilities) ? row.capabilities : {};
	const raw = isRecord(caps.reasoning) ? caps.reasoning
		: isRecord(row.reasoning) ? row.reasoning : undefined;
	if (!raw) {
		return undefined;
	}
	const allowed = Array.isArray(raw.allowed_options)
		? raw.allowed_options.filter(isReasoningOption)
		: [];
	if (allowed.length === 0) {
		return undefined;
	}
	return {
		allowed,
		default: isReasoningOption(raw.default) ? raw.default : undefined,
	};
}

/**
 * Pick a listed option. `prefer` is used when reasoning is on (`low` if allowed). A model whose options are not listed
 * is asked all the same, `prefer` or `on`, else `off`: a turn that names no effort runs at the model's default, and
 * reasons when it should not.
 */
export function pickReasoningOption(
	allowed:ReasoningOption[] | undefined,
	reasoning:boolean,
	prefer?:ReasoningOption,
):ReasoningOption | undefined {
	if (!allowed || allowed.length === 0) {
		return reasoning ? prefer ?? 'on' : 'off';
	}
	if (!reasoning) {
		return allowed.includes('off') ? 'off' : undefined;
	}
	if (prefer && allowed.includes(prefer)) {
		return prefer;
	}
	if (allowed.includes('low')) {
		return 'low';
	}
	if (allowed.includes('on')) {
		return 'on';
	}
	return undefined;
}

function rowVision(row:{ [key:string]:unknown }):boolean | undefined {
	if (typeof row.vision === 'boolean') {
		return row.vision;
	}
	if (isRecord(row.capabilities) && typeof row.capabilities.vision === 'boolean') {
		return row.capabilities.vision;
	}
	const type = typeof row.type === 'string' ? row.type.toLowerCase() : '';
	if (type === 'vlm' || type === 'vision') {
		return true;
	}
	return undefined;
}

/** Whether a native catalog row is a mixture of experts: `qwen3moe`, `26B-A4B`, `64x1.2B`, or a copy loaded with a count of experts. */
function hasExperts(row:{ [key:string]:unknown }, loaded:HttpLoadConfig | undefined):boolean {
	return /moe/i.test(String(row.architecture ?? '')) || /-A\d|\dx\d/i.test(String(row.params_string ?? '')) || (loaded?.numExperts ?? 0) > 0;
}

export function asModelList(payload:unknown):ModelInfo[] {
	const fromData = asChatCompletionsList(payload);
	if (fromData.length > 0) {
		return fromData;
	}
	return asNativeList(payload);
}

function asChatCompletionsList(payload:unknown):ModelInfo[] {
	if (!isRecord(payload) || !Array.isArray(payload.data)) {
		return [];
	}
	const out:ModelInfo[] = [];
	for (const row of payload.data) {
		if (!isRecord(row) || typeof row.id !== 'string' || !row.id) {
			continue;
		}
		out.push({
			id: row.id,
			state: rowState(row),
			type: typeof row.type === 'string' ? row.type : undefined,
			loaded: typeof row.loaded === 'boolean' ? row.loaded : undefined,
			vision: rowVision(row),
			reasoning: rowReasoning(row),
			modalities: rowModalities(row),
		});
	}
	return out;
}

/** A row's `architecture.input_modalities` and `output_modalities`, when it lists both. */
function rowModalities(row:{ [key:string]:unknown }):ModelModalities | undefined {
	const arch = row.architecture;
	if (!isRecord(arch) || !Array.isArray(arch.input_modalities) || !Array.isArray(arch.output_modalities)) {
		return undefined;
	}
	return { input: arch.input_modalities.filter((m) => typeof m === 'string'), output: arch.output_modalities.filter((m) => typeof m === 'string') };
}

/** A row's load state: its `state`, or the `status.value` a llama.cpp server in router mode lists, `failed` where its last load failed. */
function rowState(row:{ [key:string]:unknown }):string | undefined {
	if (typeof row.state === 'string') {
		return row.state;
	}
	if (!isRecord(row.status)) {
		return undefined;
	}
	return row.status.failed === true ? 'failed' : typeof row.status.value === 'string' ? row.status.value : undefined;
}

function asNativeList(payload:unknown):ModelInfo[] {
	if (!isRecord(payload) || !Array.isArray(payload.models)) {
		return [];
	}
	const out:ModelInfo[] = [];
	for (const row of payload.models) {
		if (!isRecord(row)) {
			continue;
		}
		const id = typeof row.key === 'string' ? row.key
			: typeof row.id === 'string' ? row.id : '';
		if (!id) {
			continue;
		}
		const copies = loadedCopies(row);
		const loadedConfig = copies[0] && readLoadConfig(copies[0].config);
		const caps = isRecord(row.capabilities) ? row.capabilities : {};
		out.push({
			id,
			type: typeof row.type === 'string' ? row.type : undefined,
			loaded: copies.length > 0,
			vision: typeof caps.vision === 'boolean' ? caps.vision : rowVision(row),
			reasoning: rowReasoning(row),
			sizeBytes: typeof row.size_bytes === 'number' ? row.size_bytes : undefined,
			params: typeof row.params_string === 'string' ? row.params_string : undefined,
			toolUse: typeof caps.trained_for_tool_use === 'boolean' ? caps.trained_for_tool_use : undefined,
			architecture: typeof row.architecture === 'string' ? row.architecture : undefined,
			maxContextLength: typeof row.max_context_length === 'number' ? row.max_context_length : undefined,
			format: typeof row.format === 'string' ? row.format : undefined,
			isMixtureOfExperts: hasExperts(row, loadedConfig) || undefined,
			loadedConfig,
		});
	}
	return out;
}

function matchesName(model:ModelInfo, name:string):boolean {
	return modelIDsMatch(model.id, name);
}

export function modelIDsMatch(id:string, name:string):boolean {
	if (id === name) {
		return true;
	}
	return id.endsWith(name) || name.endsWith(id) || id.includes(name) || name.includes(id);
}

/** The catalog row `name` means: exactly that id, else a close spelling of it. */
export function findModel(pool:ModelInfo[], name:string):ModelInfo | undefined {
	return pool.find((m) => m.id === name) ?? pool.find((m) => matchesName(m, name));
}

/** A decision model (LM Studio's `decision` type): it answers through the server's System One endpoint, not chat. */
export function isDecisionModel(model:ModelInfo):boolean {
	return model.type === 'decision';
}

/** An encoder (BERT and kin) only scores or embeds; a chat server cannot make it answer. */
export function isEncoderModel(model:ModelInfo):boolean {
	return /bert|encoder/i.test(model.architecture ?? '');
}

/** Higher is a better default. Active params near 4B, then total size near `targetB` (20). */
export function modelGrade(id:string, targetB = 20):number {
	const active = Number(id.match(/\W[ae](\d+)b(?:-|$)/i)?.[1]);
	const total = Number(id.match(/(?:^|\W)(\d+)b(?:-|$)/i)?.[1]);
	return (Number.isFinite(active) ? -Math.abs(active - 4) : -8)
		+ (Number.isFinite(total) ? -Math.abs(total - targetB) / 10 : -4);
}

/**
 * One chat model only. An explicit `requested` id wins if it is in the catalog
 * (loading it may unload whatever is in VRAM). Otherwise stay on a loaded
 * model. Within that set — or the full catalog when load state is unknown —
 * `modelGrade` picks the default.
 */
export function pickSingleChatModel(
	models:ModelInfo[],
	preferred:string[] = PREFERRED_MODELS,
	requested?:string,
):string | undefined {
	const chat = models.filter((m) => !isEmbeddingModel(m) && !isEncoderModel(m));
	const loaded = chat.filter(isLoadedModel);
	const pool = loaded.length > 0 ? loaded : chat;
	if (requested) {
		const hit = findModel(chat, requested) ?? findModel(pool, requested);
		if (hit) {
			return hit.id;
		}
	}
	return maxBy(pool, (m) => modelGrade(m.id))?.id;
}

/**
 * The catalog addresses that answered 404, by server root: a server without LM Studio's own routes is not asked for
 * them again while it answers on another. A root that gives no catalog at all is asked every one again next time, so a
 * server started there since (LM Studio after another) is read in full.
 */
const NOT_FOUND = new Map<string, Set<string>>();

function catalogURLs(root:string):string[] {
	const missing = NOT_FOUND.get(root);
	return [`${root}/api/v1/models`, `${root}/api/v0/models`, `${root}/v1/models`].filter((url) => !missing?.has(url));
}

/** Native `/api/v0/models` includes `state`; `/v1/models` often does not. */
export async function fetchModelCatalog(
	root:string,
	opts:{ timeoutMs?:number; headers?:{ [header:string]:string }; fetch?:typeof fetch } = {},
):Promise<ModelInfo[]> {
	const timeoutMs = opts.timeoutMs ?? 4000;
	const get = opts.fetch ?? fetch;
	const base = root.replace(/\/+$/, '');
	let fallback:ModelInfo[] = [];
	for (const url of catalogURLs(base)) {
		try {
			const res = await get(url, {
				headers: opts.headers,
				signal: AbortSignal.timeout(timeoutMs),
			});
			if (!res.ok) {
				if (res.status === 404) {
					getOrAdd(NOT_FOUND, base, () => new Set<string>()).add(url);
				}
				continue;
			}
			const list = asModelList(await res.json());
			if (list.length === 0) {
				continue;
			}
			if (list.some(isLoadedModel) || list.some((m) => m.state !== undefined || m.loaded !== undefined)) {
				return list;
			}
			if (fallback.length === 0) {
				fallback = list;
			}
		}
		catch {
			continue;
		}
	}
	if (fallback.length === 0) {
		NOT_FOUND.delete(base);
	}
	return fallback;
}

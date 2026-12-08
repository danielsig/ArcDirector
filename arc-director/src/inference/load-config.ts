import { isRecord } from '../json.js';
import type { ModelInfo } from './models.js';
import { pickBy } from '../utils/collections.js';

/** How LM Studio loads a model. What is left out is as LM Studio has it: the model's own saved settings, or a copy loaded already. */
export interface HttpLoadConfig {
	/** Tokens all its slots share (`n_ctx`). LM Studio rounds it up to whole blocks ({@link CONTEXT_BLOCK}). */
	contextLength?:number;
	/** Requests it answers at once. */
	parallel?:number;
	flashAttention?:boolean;
	offloadKvCacheToGpu?:boolean;
	/** Prompt tokens it takes in at a time. */
	evalBatchSize?:number;
	/** Prompt tokens the GPU computes at a time. */
	physicalBatchSize?:number;
	/** Points in a prompt it keeps the state of, to go back to. */
	contextCheckpoints?:number;
	/** Experts of a mixture of experts it runs. */
	numExperts?:number;
}

/** A copy of a model LM Studio has loaded, and its settings as LM Studio names them. */
export interface LoadedCopy {
	id:string;
	config:{ [key:string]:unknown };
}

/** Each setting's name in LM Studio's load request, and in what it says a copy is loaded with. */
export const LOAD_FIELDS:{ readonly [field in keyof HttpLoadConfig]-?:string } = {
	contextLength: 'context_length',
	parallel: 'parallel',
	flashAttention: 'flash_attention',
	offloadKvCacheToGpu: 'offload_kv_cache_to_gpu',
	evalBatchSize: 'eval_batch_size',
	physicalBatchSize: 'physical_batch_size',
	contextCheckpoints: 'context_checkpoints',
	numExperts: 'num_experts',
};
const LOAD_KEYS = Object.keys(LOAD_FIELDS) as (keyof HttpLoadConfig)[];
/** What only llama.cpp, which runs GGUF files, loads with. */
const LLAMA_CPP_ONLY:ReadonlySet<keyof HttpLoadConfig> = new Set(['flashAttention', 'offloadKvCacheToGpu', 'evalBatchSize', 'physicalBatchSize', 'contextCheckpoints', 'numExperts']);
/** LM Studio gives a context in whole blocks of this many tokens. */
const CONTEXT_BLOCK = 256;

/** Whether a copy loaded with `got` serves as `want` asks: with every setting it names, or as many slots and more. */
export function loadConfigFits(got:{ [key:string]:unknown }, want:HttpLoadConfig):boolean {
	const asked = loadFields(want);
	return Object.values(LOAD_FIELDS).every((field) => {
		const has = field === LOAD_FIELDS.contextLength ? instanceContextLength(got) : got[field];
		const wants = asked[field];
		return wants === undefined || has === undefined || has === wants || (field === LOAD_FIELDS.parallel && Number(has) > Number(wants));
	});
}

/** `load` as LM Studio names it: only what it sets, its context in whole blocks. */
export function loadFields(load:HttpLoadConfig):{ [key:string]:unknown } {
	const { contextLength } = load;
	const whole = { ...load, contextLength: contextLength && Math.ceil(contextLength / CONTEXT_BLOCK) * CONTEXT_BLOCK };
	return Object.fromEntries(LOAD_KEYS.filter((key) => whole[key] !== undefined).map((key) => [LOAD_FIELDS[key], whole[key]]));
}

/** The loaded copies of a native catalog row. */
export function loadedCopies(row:{ [key:string]:unknown }):LoadedCopy[] {
	return (Array.isArray(row.loaded_instances) ? row.loaded_instances : [])
		.filter((copy):copy is { [key:string]:unknown } & { id:string } => isRecord(copy) && typeof copy.id === 'string' && copy.id !== '')
		.map(({ id, config }) => ({ id, config: isRecord(config) ? config : {} }));
}

/** What LM Studio says a copy is loaded with. */
export function readLoadConfig(config:{ [key:string]:unknown }):HttpLoadConfig {
	return Object.fromEntries(LOAD_KEYS.filter((key) => config[LOAD_FIELDS[key]] !== undefined).map((key) => [key, config[LOAD_FIELDS[key]]]));
}

/**
 * `load` without what `model` does not support: more context than it takes (a load asking for more gets less, so it
 * would never fit), experts of one not known to have any, and llama.cpp's settings for a model another engine runs.
 */
export function withoutUnsupported(load:HttpLoadConfig, model:ModelInfo | undefined):HttpLoadConfig {
	const { contextLength, numExperts, ...rest } = load;
	const supported:HttpLoadConfig = {
		...rest,
		contextLength: contextLength && Math.min(contextLength, model?.maxContextLength ?? Infinity),
		numExperts: model && !model.isMixtureOfExperts ? undefined : numExperts,
	};
	const elsewhere = model?.format !== undefined && model.format !== 'gguf';
	return elsewhere ? pickBy(supported, (unused, key) => !LLAMA_CPP_ONLY.has(key)) : supported;
}

/**
 * One request's even share of a context of `contextLength` tokens that `parallel` slots share, with all of them busy.
 * LM Studio's slots share theirs as one pool, any request filling any part of it; with Unified KV Cache off (which it
 * does not report) each has the whole context instead.
 */
export function contextPerSlot(contextLength:number, parallel:number | undefined):number {
	return Math.floor(contextLength / Math.max(1, parallel ?? 1));
}

export function configNumber(config:{ [key:string]:unknown }, ...keys:string[]):number | undefined {
	for (const key of keys) {
		const n = config[key];
		if (typeof n === 'number' && Number.isFinite(n) && n > 0) {
			return n;
		}
	}
	return undefined;
}

export function instanceContextLength(config:{ [key:string]:unknown }):number | undefined {
	return configNumber(config, 'context_length', 'contextLength', 'n_ctx', 'max_context_length');
}
